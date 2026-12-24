import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve } from "node:path";
import { parseYAML } from "confbox";
import { expect, it } from "vite-plus/test";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";

isolateGitEnv();

function workflowFile(name) {
  return parseYAML(readFileSync(`.github/workflows/${name}.yml`, "utf8"));
}

const { jobs: canary, concurrency: canaryLine } = workflowFile("canary");
const { jobs: nightly, concurrency: nightlyLine } = workflowFile("nightly");
const { concurrency: releaseLine } = workflowFile("release");
const { concurrency: republishLine } = workflowFile("docker-publish");

it("only the newest canary and nightly wait, while every release does", () => {
  for (const line of [canaryLine, nightlyLine]) {
    expect(line.queue ?? "single").toBe("single");
    expect(line["cancel-in-progress"] ?? false).toBe(false);
  }
  expect(releaseLine).toMatchObject({ queue: "max", "cancel-in-progress": false });
  expect(republishLine).toEqual(releaseLine);
  expect(new Set([canaryLine.group, nightlyLine.group, releaseLine.group]).size).toBe(3);
});

for (const [channel, workflow, image] of [
  ["canary", canary, workflowFile("docker-image").jobs.publish],
  ["nightly", nightly, nightly.image],
]) {
  const { steps } = image;
  const promote = steps.findIndex((step) => /--tag "\$\{|move-image-tags\.sh/.test(step.run));

  it(`checks ${channel} ancestry before moving the image tag`, () => {
    const guard = steps.findIndex((step) =>
      step.run?.startsWith(`bash scripts/ci/check-channel.sh ${channel} `),
    );
    expect(guard).toBeGreaterThanOrEqual(0);
    expect(guard).toBeLessThan(promote);
    if (channel === "canary") {
      expect(canary.image.with.tag).toBe(channel);
      expect(steps[guard].if).toBe("inputs.tag == 'canary'");
    } else {
      expect(steps[guard].if).toBeUndefined();
    }
  });

  it(`publishes the newest ${channel} notes, whichever attempt uploaded them`, () => {
    const upload = steps.findIndex((step) => step.uses?.startsWith("actions/upload-artifact@"));
    expect(upload).toBeGreaterThan(promote);
    const inputs = workflow.publish.with;
    expect(basename(steps[upload].with.path)).toBe(inputs["extra-notes"]);
    expect(steps[upload].with.name).toBe(inputs["assets-artifact"]);
    expect(inputs["assets-artifact"]).not.toContain("${{");
    expect(steps[upload].with.overwrite).toBe(true);
  });
}

it(
  "a queued image cannot roll a channel back to an earlier commit",
  { tags: ["kind/slow", "feature/release"] },
  ({ onTestFinished }) => {
    const cwd = mkdtempSync(join(tmpdir(), "channel-"));
    onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", args, { cwd, encoding: "utf8" }).trim();
    git("init", "-q");
    const commit = (name) => {
      git(
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.org",
        "commit",
        "--allow-empty",
        "-m",
        name,
      );
      return git("rev-parse", "HEAD");
    };
    const a = commit("A");
    const b = commit("B");
    const check = (sha) =>
      spawnSync("bash", [resolve("scripts/ci/check-channel.sh"), "canary", sha], { cwd }).status;
    expect(check(a)).toBe(0);
    git("tag", "canary", b);
    expect(check(a)).toBe(1);
    expect(check(b)).toBe(0);
    expect(check(commit("C"))).toBe(0);
  },
);
