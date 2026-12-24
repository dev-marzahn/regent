import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseYAML } from "confbox";
import { expect, it } from "vite-plus/test";
import pkg from "../../package.json" with { type: "json" };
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

it.each([
  ["canary", canary],
  ["nightly", nightly],
])("the %s image names the 9router version that package.json is forked from", (_channel, jobs) => {
  const [regent] = JSON.parse(jobs.images.with.images);
  expect(regent["build-args"].FORKED_FROM_VERSION).toBe(pkg.forkedFrom.version);
});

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
