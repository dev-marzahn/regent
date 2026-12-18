import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";

const scriptPath = resolve(import.meta.dirname, "../../scripts/ci/docker-image-verify.sh");

const tempDirs = [];

function createSandbox(stubs = {}) {
  const root = mkdtempSync(join(tmpdir(), "docker-image-verify-test-"));
  const binDir = join(root, "bin");
  const outDir = join(root, "out");
  tempDirs.push(root);

  mkdirSync(binDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });
  const logFile = join(root, "calls.log");
  writeFileSync(logFile, "");

  const envPath = `${binDir}:${process.env.PATH || "/usr/bin:/bin"}`;

  for (const [name, body] of Object.entries(stubs)) {
    const filePath = join(binDir, name);
    writeFileSync(filePath, `#!/usr/bin/env bash\n${body}\n`);
    chmodSync(filePath, 0o755);
  }

  return {
    root,
    outDir,
    logFile,
    run(args, extraEnv = {}) {
      return spawnSync("bash", [scriptPath, ...args], {
        encoding: "utf8",
        env: {
          ...process.env,
          PATH: envPath,
          TEST_LOG: logFile,
          TEST_ROOT: root,
          ...extraEnv,
        },
      });
    },
  };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("docker-image-verify.sh argument validation", () => {
  it("rejects missing and unknown commands with exit code 2", () => {
    const sandbox = createSandbox();

    const empty = sandbox.run([]);
    expect(empty.status).toBe(2);
    expect(empty.stderr).toContain("Unknown command: <empty>");

    const unknown = sandbox.run(["bogus"]);
    expect(unknown.status).toBe(2);
    expect(unknown.stderr).toContain("Unknown command: bogus");
  });

  it("rejects wrong argument counts for smoke and verify-platforms", () => {
    const sandbox = createSandbox();

    const smokeShort = sandbox.run(["smoke", "img:canary", "linux/amd64", "c1", "3"]);
    expect(smokeShort.status).toBe(2);
    expect(smokeShort.stderr).toContain("Usage:");

    const verifyShort = sandbox.run(["verify-platforms", "img:canary"]);
    expect(verifyShort.status).toBe(2);
    expect(verifyShort.stderr).toContain("Usage:");
  });

  it("rejects non-positive or malformed max-attempts values", () => {
    const sandbox = createSandbox();

    for (const invalid of ["0", "-1", "01", "abc", "5x"]) {
      const res = sandbox.run(["smoke", "img:canary", "linux/amd64", "c1", invalid, "canary"]);
      expect(res.status).toBe(2);
      expect(res.stderr).toContain(`Invalid max attempts: ${invalid}`);
    }
  });
});

describe("docker-image-verify.sh verify-platforms", () => {
  function runVerify(manifestJson) {
    const sandbox = createSandbox({
      docker: `
printf 'docker %s\\n' "$*" >> "$TEST_LOG"
if [[ "$1" == "buildx" && "$2" == "imagetools" && "$3" == "inspect" && "$4" == "--raw" ]]; then
  cat "$TEST_ROOT/manifest.json"
  exit 0
fi
if [[ "$1" == "buildx" && "$2" == "imagetools" && "$3" == "inspect" ]]; then
  echo "Name: $4"
  exit 0
fi
exit 1
`,
    });
    writeFileSync(join(sandbox.root, "manifest.json"), JSON.stringify(manifestJson));
    const prefix = join(sandbox.outDir, "inspect");
    const result = sandbox.run(["verify-platforms", "ghcr.io/acme/regent:canary", prefix]);
    return { sandbox, prefix, result };
  }

  it("accepts linux/amd64 and linux/arm64 in any order and ignores null platform entries", () => {
    const { prefix, result } = runVerify({
      manifests: [
        { platform: { os: "linux", architecture: "arm64" } },
        { platform: null },
        { platform: { os: "linux" } },
        { platform: { os: "linux", architecture: "amd64" } },
      ],
    });

    expect(result.status).toBe(0);
    expect(readFileSync(`${prefix}.txt`, "utf8")).toContain("Name: ghcr.io/acme/regent:canary");
    expect(JSON.parse(readFileSync(`${prefix}.json`, "utf8")).manifests).toHaveLength(4);
  });

  it("fails when a required platform is missing, duplicated, or extra", () => {
    const cases = [
      [{ platform: { os: "linux", architecture: "amd64" } }],
      [
        { platform: { os: "linux", architecture: "amd64" } },
        { platform: { os: "linux", architecture: "amd64" } },
      ],
      [
        { platform: { os: "linux", architecture: "amd64" } },
        { platform: { os: "linux", architecture: "arm64" } },
        { platform: { os: "linux", architecture: "arm" } },
      ],
    ];

    for (const manifests of cases) {
      const { result } = runVerify({ manifests });
      expect(result.status).toBe(1);
      expect(result.stderr).toContain("manifest platforms do not match exactly:");
    }
  });
});

describe("docker-image-verify.sh smoke", () => {
  function createSmokeSandbox(passOnAttempt) {
    return createSandbox({
      sleep: "exit 0",
      docker: `
printf 'docker %s\\n' "$*" >> "$TEST_LOG"
if [[ "$1" == "logs" ]]; then
  echo "container-log-line"
fi
exit 0
`,
      curl: `
count_file="$TEST_ROOT/curl-count"
count=0
if [[ -f "$count_file" ]]; then
  count="$(cat "$count_file")"
fi
count=$((count + 1))
printf '%s' "$count" > "$count_file"
printf 'curl %s\\n' "$*" >> "$TEST_LOG"
if [[ "$count" -ge "${passOnAttempt}" ]]; then
  echo '{"status":"ok"}'
  exit 0
fi
exit 22
`,
    });
  }

  it("runs the container, retries health checks until healthy, and removes the container", () => {
    const sandbox = createSmokeSandbox(3);
    const result = sandbox.run([
      "smoke",
      "ghcr.io/acme/regent:canary",
      "linux/amd64",
      "regent-smoke",
      "5",
      "linux/amd64",
    ]);

    expect(result.status).toBe(0);
    expect(result.stdout).toContain("linux/amd64 health check passed");

    const log = readFileSync(sandbox.logFile, "utf8");
    expect(log).toContain(
      "docker run --detach --name regent-smoke --platform linux/amd64 --publish 20128:20128 ghcr.io/acme/regent:canary",
    );
    expect(log).toContain("docker rm -f regent-smoke");
    expect(log).not.toContain("docker logs");
    expect(log.match(/^curl /gm)).toHaveLength(3);
  });

  it("dumps container logs, cleans up, and exits non-zero when attempts are exhausted", () => {
    const sandbox = createSmokeSandbox(99);
    const result = sandbox.run([
      "smoke",
      "ghcr.io/acme/regent:canary",
      "linux/arm64",
      "regent-smoke-fail",
      "6",
      "linux/arm64",
    ]);

    expect(result.status).toBe(1);
    expect(result.stderr).toContain("Waiting for linux/arm64 health check (5/6)");
    expect(result.stderr).toContain("linux/arm64 health check failed; container logs follow:");
    expect(result.stdout).toContain("container-log-line");

    const log = readFileSync(sandbox.logFile, "utf8");
    expect(log).toContain("docker logs regent-smoke-fail");
    expect(log).toContain("docker rm -f regent-smoke-fail");
    expect(log.match(/^curl /gm)).toHaveLength(6);
  });
});
