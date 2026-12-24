import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseYAML } from "confbox";
import { beforeEach, describe, expect, it } from "vite-plus/test";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";

isolateGitEnv();

let cwd;
let outputFile;

beforeEach(() => {
  cwd = mkdtempSync(join(tmpdir(), "release-workflow-"));
  outputFile = join(cwd, "github-output.txt");
  writeFileSync(outputFile, "");
  return () => rmSync(cwd, { recursive: true, force: true });
});

function stepOutputs() {
  const lines = readFileSync(outputFile, "utf8").split("\n").filter(Boolean);
  return Object.fromEntries(lines.map((line) => line.split(/=(.*)/s).slice(0, 2)));
}

function runnerEnv(env) {
  return {
    ...process.env,
    GITHUB_OUTPUT: outputFile,
    GITHUB_STEP_SUMMARY: join(cwd, "summary.md"),
    ...env,
  };
}

const VERSION = "102.12.0";
const NIGHTLY = `sha256:${"1".repeat(64)}`;
const STABLE = `sha256:${"2".repeat(64)}`;

const FAKE_DOCKER = `#!/usr/bin/env bash
ref="\${!#}"
case "$2 $3" in
  "imagetools inspect") cat "$FAKES/\${ref##*:}.json" ;;
  "imagetools create")
    [[ "$4" == --tag ]] || exit 1
    echo "{\\"digest\\": \\"\${REGISTRY_KEEPS_DIGEST:-\${ref#*@}}\\"}" > "$FAKES/\${5##*:}.json"
    ;;
  *)
    for arg in NIGHTLY_IMAGE=ghcr.io/o/r@${NIGHTLY} RELEASE_VERSION=${VERSION}; do
      [[ " $* " == *" --build-arg=$arg "* ]] || exit 1
    done
    while [[ "$1" != --metadata-file ]]; do shift; done
    echo '{"containerimage.digest": "${STABLE}"}' > "$2"
    ;;
esac
`;

function writeFake(name, content) {
  writeFileSync(join(cwd, name), content, { mode: 0o755 });
}

function runWithFakes(script, args, env = {}) {
  writeFake("docker", FAKE_DOCKER);
  return spawnSync("bash", [resolve("scripts/ci", script), ...args], {
    encoding: "utf8",
    env: runnerEnv({ FAKES: cwd, PATH: `${cwd}:${process.env.PATH}`, ...env }),
  });
}

describe("release image", { tags: ["feature/release"] }, () => {
  const COMMIT = "a".repeat(40);

  const FAKE_GH = `#!/usr/bin/env bash
while [[ "$1" != --dir ]]; do shift; done
cp "$FAKES/record.json" "$2/nightly-image.json"
`;

  function platformImages(env, layers) {
    const Labels = {
      "org.opencontainers.image.revision": COMMIT,
      "org.opencontainers.image.version": VERSION,
    };
    const image = { config: { Env: env, Labels }, rootfs: { diff_ids: layers } };
    return { "linux/amd64": image, "linux/arm64": image };
  }

  function buildReleaseImage({ record, stableLayers = ["sha256:base", "sha256:app"] }) {
    writeFake("gh", FAKE_GH);
    if (record) writeFake("record.json", JSON.stringify(record));
    const images = {
      [NIGHTLY]: platformImages(["REGENT_CHANNEL=nightly"], ["sha256:base", "sha256:app"]),
      [STABLE]: platformImages([`REGENT_RELEASE_VERSION=${VERSION}`], stableLayers),
    };
    for (const [digest, image] of Object.entries(images)) {
      writeFake(`${digest.slice("sha256:".length)}.json`, JSON.stringify(image));
    }
    return runWithFakes("stable-image.sh", ["ghcr.io/o/r", COMMIT, VERSION, "7"], {
      GITHUB_REPOSITORY: "o/r",
    });
  }

  it("hands over the digest of the nightly's image with the release version", () => {
    const { status } = buildReleaseImage({ record: { commit: COMMIT, digest: NIGHTLY } });
    expect(status).toBe(0);
    expect(stepOutputs()).toEqual({ digest: STABLE });
  });

  it.each([
    ["a nightly that recorded no image", {}, "built no image"],
    [
      "a record of another commit",
      { record: { commit: "b".repeat(40), digest: NIGHTLY } },
      "names no image",
    ],
    ["a record without a digest", { record: { commit: COMMIT } }, "names no image"],
    [
      "an image with other layers than the nightly's",
      { record: { commit: COMMIT, digest: NIGHTLY }, stableLayers: ["sha256:rebuilt"] },
      "is not the nightly image",
    ],
  ])("refuses %s and hands over no digest", (_, nightly, reason) => {
    const { status, stdout } = buildReleaseImage(nightly);
    expect(status).toBe(1);
    expect(stdout).toContain(reason);
    expect(stepOutputs()).toEqual({});
  });
});

describe("moving image tags", { tags: ["feature/release"] }, () => {
  const TAGS = [VERSION, "latest", "102", "102.12"];

  function taggedDigests() {
    return TAGS.filter((tag) => existsSync(join(cwd, `${tag}.json`))).map((tag) => [
      tag,
      JSON.parse(readFileSync(join(cwd, `${tag}.json`), "utf8")).digest,
    ]);
  }

  it("points every tag at the digest it is given", () => {
    const { status } = runWithFakes("move-image-tags.sh", [`ghcr.io/o/r@${STABLE}`, ...TAGS]);
    expect(status).toBe(0);
    expect(taggedDigests()).toEqual(TAGS.map((tag) => [tag, STABLE]));
  });

  it("stops at the first tag that points at another digest", () => {
    const { status, stdout } = runWithFakes(
      "move-image-tags.sh",
      [`ghcr.io/o/r@${STABLE}`, ...TAGS],
      { REGISTRY_KEEPS_DIGEST: NIGHTLY },
    );
    expect(status).toBe(1);
    expect(stdout).toContain(`ghcr.io/o/r:${VERSION} points at ${NIGHTLY}, expected ${STABLE}`);
    expect(taggedDigests()).toEqual([[VERSION, NIGHTLY]]);
  });

  it("moves no tag to an image named by its tag", () => {
    const { status } = runWithFakes("move-image-tags.sh", ["ghcr.io/o/r:nightly", ...TAGS]);
    expect(status).toBe(2);
    expect(taggedDigests()).toEqual([]);
  });
});

describe("republishing a tag", { tags: ["kind/slow", "feature/release"] }, () => {
  const { jobs } = parseYAML(readFileSync(".github/workflows/docker-publish.yml", "utf8"));
  const validateTag = jobs.prepare.steps.find((step) => step.id === "release").run;

  function validate(tag, { otherTags }) {
    const git = (...args) => execFileSync("git", args, { cwd, stdio: "ignore" });
    const identity = ["-c", "user.name=Test", "-c", "user.email=test@example.com"];
    git("init", "-q");
    git(...identity, "commit", "-q", "--no-gpg-sign", "--allow-empty", "-m", "initial");
    for (const name of [tag, ...otherTags]) git("tag", "--no-sign", name);
    writeFileSync(join(cwd, "package.json"), JSON.stringify({ version: "102.0.0" }));
    mkdirSync(join(cwd, "workflow/scripts"), { recursive: true });
    execFileSync("cp", ["-R", resolve("scripts/ci"), join(cwd, "workflow/scripts/ci")]);
    execFileSync("bash", ["-euo", "pipefail", "-c", validateTag], {
      cwd,
      env: runnerEnv({ RELEASE_TAG: tag, PROMOTE_LATEST_INPUT: "true" }),
    });
    return stepOutputs();
  }

  it("takes the version from the tag, whatever package.json says", () => {
    const outputs = validate("v102.12.0", { otherTags: ["v102.11.0"] });
    expect(outputs).toMatchObject({ version: "102.12.0", floating_tags: "latest 102 102.12" });
  });

  it("leaves latest on the newer release when an older line is republished", () => {
    const outputs = validate("v101.0.5", { otherTags: ["v102.11.0"] });
    expect(outputs).toMatchObject({ version: "101.0.5", floating_tags: "101 101.0" });
  });
});
