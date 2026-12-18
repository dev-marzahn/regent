import { describe, it, expect } from "vite-plus/test";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { parseYAML } from "confbox";

const root = path.resolve(import.meta.dirname, "../..");
const composePath = path.join(root, "docker-compose.yml");
const dockerTestName =
  "resolves CREDENTIALS_KEY from .env and preserves 9router-data in docker compose config";

function dockerEnv() {
  return {
    ...process.env,
    DOCKER_CONFIG: process.env.DOCKER_CONFIG || path.join(os.userInfo().homedir, ".docker"),
  };
}

function hasDockerCompose() {
  try {
    execFileSync("docker", ["compose", "version"], { stdio: "pipe", env: dockerEnv() });
    return true;
  } catch {
    return false;
  }
}

describe("docker-compose.yml preserves .env forwarding and existing volume data", () => {
  const doc = parseYAML(fs.readFileSync(composePath, "utf8"));

  it("loads optional .env via env_file and guards required secrets", () => {
    const regent = doc.services.regent;
    expect(regent.env_file).toContainEqual({ path: ".env", required: false });
    expect(regent.environment.INITIAL_PASSWORD).toMatch(/^\$\{INITIAL_PASSWORD:\?/);
    expect(regent.environment.JWT_SECRET).toMatch(/^\$\{JWT_SECRET:\?/);
  });

  it("keeps the 9router-data volume name for existing Compose installs", () => {
    expect(doc.services.regent.volumes).toContain("regent-data:/app/data");
    expect(doc.volumes["regent-data"]?.name).toBe("9router-data");
  });

  it("excludes the docker compose test from test:fast and includes it in test:heavy", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(root, "package.json"), "utf8"));
    const fastFilter = pkg.scripts["test:fast"].match(/--tagsFilter\s+'([^']+)'/)?.[1];
    const heavyFilter = pkg.scripts["test:heavy"].match(/--tagsFilter\s+'([^']+)'/)?.[1];
    expect(fastFilter).toBe("!kind/*");
    expect(heavyFilter).toBe("kind/*");

    const vpBin = path.join(
      root,
      "node_modules",
      ".bin",
      process.platform === "win32" ? "vp.cmd" : "vp",
    );
    const testFile = path.join(root, "tests", "unit", "docker-compose-config.test.js");
    const listTests = (filter) =>
      execFileSync(vpBin, ["test", "list", "--tagsFilter", filter, testFile], {
        cwd: root,
        encoding: "utf8",
      });

    expect(listTests(fastFilter)).not.toContain(dockerTestName);
    expect(listTests(heavyFilter)).toContain(dockerTestName);
  });

  it(
    "resolves CREDENTIALS_KEY from .env and preserves 9router-data in docker compose config",
    { tags: ["kind/docker", "feature/docker"] },
    (ctx) => {
      if (!hasDockerCompose()) ctx.skip();
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-compose-test-"));
      try {
        fs.copyFileSync(composePath, path.join(tmpDir, "docker-compose.yml"));
        fs.writeFileSync(
          path.join(tmpDir, ".env"),
          [
            "INITIAL_PASSWORD=test-pass",
            "JWT_SECRET=test-jwt-secret",
            "CREDENTIALS_KEY=test-credentials-key",
            "API_KEY_SECRET=test-api-key-secret",
          ].join("\n") + "\n",
        );
        const resolvedYaml = execFileSync("docker", ["compose", "config"], {
          cwd: tmpDir,
          encoding: "utf8",
          env: dockerEnv(),
        });
        const resolved = parseYAML(resolvedYaml);
        expect(resolved.services.regent.environment.CREDENTIALS_KEY).toBe("test-credentials-key");
        expect(resolved.services.regent.environment.API_KEY_SECRET).toBe("test-api-key-secret");
        expect(resolved.volumes["regent-data"]?.name).toBe("9router-data");
      } finally {
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    },
  );
});
