import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseYAML } from "confbox";
import { describe, expect, it } from "vite-plus/test";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";

isolateGitEnv();

const dockerPublish = parseYAML(readFileSync(".github/workflows/docker-publish.yml", "utf8"));
const floatingTagsScript = resolve("scripts/ci/floating-tags.mjs");

function runValidateStep(tag, eventName, cwd) {
  const step = dockerPublish.jobs.prepare.steps.find((entry) => entry.id === "release");
  const outputPath = join(cwd, "github-output.txt");
  const summaryPath = join(cwd, "github-step-summary.md");
  writeFileSync(outputPath, "");
  writeFileSync(summaryPath, "");
  execFileSync("bash", ["-euo", "pipefail", "-c", step.run], {
    cwd,
    env: {
      ...process.env,
      RELEASE_TAG: tag,
      EVENT_NAME: eventName,
      PROMOTE_LATEST_INPUT: "false",
      GITHUB_OUTPUT: outputPath,
      GITHUB_STEP_SUMMARY: summaryPath,
    },
    encoding: "utf8",
  });
  return Object.fromEntries(
    readFileSync(outputPath, "utf8")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => {
        const index = line.indexOf("=");
        return [line.slice(0, index), line.slice(index + 1)];
      }),
  );
}

function setupTempRepo(version) {
  const cwd = mkdtempSync(join(tmpdir(), "release-workflow-"));
  const git = (...args) =>
    execFileSync("git", args, {
      cwd,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
  git("init", "-q");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  writeFileSync(join(cwd, "package.json"), JSON.stringify({ version }));
  mkdirSync(join(cwd, "cli"), { recursive: true });
  writeFileSync(join(cwd, "cli/package.json"), JSON.stringify({ version }));
  mkdirSync(join(cwd, "workflow/scripts/ci"), { recursive: true });
  writeFileSync(
    join(cwd, "workflow/scripts/ci/floating-tags.mjs"),
    readFileSync(floatingTagsScript, "utf8"),
  );
  git("add", "package.json", "cli/package.json");
  git("commit", "-q", "-m", "initial");
  return cwd;
}

describe("docker-publish release job", { tags: ["feature/release"] }, () => {
  it("calls the shared conventions release workflow without Gradle tasks after prepare and publish", () => {
    const { prepare, release } = dockerPublish.jobs;
    expect(prepare.steps.some((step) => step.id === "release")).toBe(true);
    expect(prepare.outputs.publish_release).toBe("${{ steps.release.outputs.publish_release }}");
    expect(release.uses).toMatch(
      /^dev-marzahn\/conventions\/\.github\/workflows\/release\.yml@\d+\.\d+\.\d+$/,
    );
    expect(release.needs).toEqual(["prepare", "publish"]);
    expect(release.permissions).toEqual({ actions: "read", contents: "write" });
    expect(release.with).toEqual({
      "heavy-test-task": "",
      "lint-task": "",
      "nightly-workflow": "",
    });
    expect(release.with["assets-artifact"]).toBeUndefined();
    expect(release.if).toBe(
      "github.event_name == 'push' && needs.prepare.outputs.publish_release == 'true'",
    );
  });
});

describe("docker-publish prepare validation", { tags: ["kind/slow", "feature/release"] }, () => {
  it.each([
    ["v102.12.0", "true"],
    ["v102.12.0-rc.1", "false"],
    ["v0.5.123", "false"],
  ])("sets publish_release for %s to %s", (tag, expected) => {
    const cwd = setupTempRepo(tag.slice(1));
    try {
      const outputs = runValidateStep(tag, "push", cwd);
      expect(outputs.publish_release).toBe(expected);
    } finally {
      rmSync(cwd, { recursive: true, force: true });
    }
  });
});
