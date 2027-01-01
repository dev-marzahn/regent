import { spawnSync } from "node:child_process";
import { copyFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";
import { createScratchRepo } from "./helpers/scratchRepo.js";

isolateGitEnv();

const ROOT = resolve(import.meta.dirname, "../..");
const CHECK = join(ROOT, "scripts/ci/check-pr.sh");
const COVERAGE_SCRIPTS = ["coverage-summary.mjs", "diff-coverage.mjs", "coverage-ratchet.mjs"];
const INSTALLED_NODE = process.version.slice(1);

const PASSING = {
  pinnedNode: INSTALLED_NODE,
  pinnedBun: "1.0.0",
  ffmpeg: "6.1.1",
  commandStatus: 0,
  gradleStatus: 0,
  coverageBaseline: 50,
};
const FAILING = {
  pinnedNode: "0.0.1",
  pinnedBun: "2.0.0",
  ffmpeg: "5.1.0",
  commandStatus: 1,
  gradleStatus: 1,
  coverageBaseline: 90,
};

function repoWithAnUncoveredChange(checks, alsoChanged) {
  const { cwd, write, executable, commitAll } = createScratchRepo();
  const exit = `exit ${checks.commandStatus}`;

  write(".node-version", checks.pinnedNode);
  write("package.json", JSON.stringify({ packageManager: `bun@${checks.pinnedBun}` }));
  executable("bin/bun", `[ "$1" != --version ] || echo 1.0.0\n${exit}`);
  executable("bin/ffmpeg", `echo ffmpeg version ${checks.ffmpeg}`);
  executable("kotlin/gradlew", `exit ${checks.gradleStatus}`);
  executable("scripts/ci/lint-changed.sh", exit);
  for (const script of COVERAGE_SCRIPTS)
    copyFileSync(join(ROOT, "scripts/ci", script), join(cwd, "scripts/ci", script));
  write("tests/__baseline__/coverage.json", JSON.stringify({ lines: checks.coverageBaseline }));
  const half = { pct: 50, covered: 1, total: 2 };
  const total = { lines: half, statements: half, functions: half, branches: half };
  write("coverage/coverage-summary.json", JSON.stringify({ total }));
  write("coverage/lcov.info", "SF:src/a.js\nDA:1,0\nend_of_record\n");

  commitAll("base");
  write("src/a.js", "export const a = 1;\n");
  if (alsoChanged) write(alsoChanged, "changed");
  commitAll("change");
  return { cwd, write };
}

function check({
  eventName,
  event = {},
  checks = PASSING,
  workflow = "check.yml",
  baseSha = "HEAD~1",
  alsoChanged,
}) {
  const { cwd, write } = repoWithAnUncoveredChange(checks, alsoChanged);
  write("event.json", JSON.stringify(event));
  const { status, stdout, stderr } = spawnSync("bash", [CHECK], {
    cwd,
    encoding: "utf8",
    env: {
      ...process.env,
      PATH: `${join(cwd, "bin")}:${dirname(process.execPath)}:${process.env.PATH}`,
      BASE_SHA: baseSha,
      GITHUB_EVENT_NAME: eventName,
      GITHUB_EVENT_PATH: join(cwd, "event.json"),
      GITHUB_STEP_SUMMARY: join(cwd, "summary.md"),
      GITHUB_WORKFLOW_REF: `owner/repo/.github/workflows/${workflow}@refs/heads/a/b@c`,
    },
  });
  const refused = [...stdout.matchAll(/^::error::(.+) failed$/gm)].map(([, name]) => name);
  return { status, refused, stdout, stderr };
}

const NIGHTLY = { eventName: "schedule", workflow: "nightly.yml", baseSha: "" };

const pullRequest = (...labels) => ({
  eventName: "pull_request",
  event: { pull_request: { labels: labels.map((name) => ({ name })) } },
});

describe("the pull request check", () => {
  it("names every check that failed, not only the first", () => {
    expect(check({ ...pullRequest(), checks: FAILING })).toMatchObject({
      status: 1,
      refused: [
        "Node version",
        "Bun version",
        "Typecheck",
        "Design lint",
        "Design tokens",
        "Lint of changed files",
        "Changed-line coverage",
      ],
    });
  });

  it.each([
    ["runs", "a Kotlin source", "kotlin/providers/src/Catalog.kt", ["Kotlin tests"]],
    ["leaves out", "only the Kotlin docs", "kotlin/README.md", []],
  ])("%s the Kotlin tests when the change has %s", (_does, _what, alsoChanged, refused) => {
    const onlyGradleFails = { ...PASSING, gradleStatus: 1 };
    expect(
      check({ eventName: "merge_group", checks: onlyGradleFails, alsoChanged }).refused,
    ).toEqual(refused);
  });

  it("says which version a forgotten Node bump expects, and where to set it", () => {
    const { refused, stdout } = check({
      ...pullRequest("coverage-exempt"),
      checks: { ...PASSING, pinnedNode: "0.0.1" },
    });

    expect(refused).toEqual(["Node version"]);
    expect(stdout).toContain(
      `Expected v0.0.1, found v${INSTALLED_NODE}. Set the version in .github/workflows/check.yml.`,
    );
  });

  it("refuses uncovered changed lines when everything else passes", () => {
    expect(check(pullRequest("bug"))).toMatchObject({
      status: 1,
      refused: ["Changed-line coverage"],
    });
  });

  it("lets the coverage-exempt label waive the changed-line rule", () => {
    expect(check(pullRequest("coverage-exempt"))).toMatchObject({ status: 0, refused: [] });
  });

  it.each(["merge_group", "push"])("leaves the changed-line rule out on a %s", (eventName) => {
    expect(check({ eventName })).toMatchObject({ status: 0, refused: [] });
  });

  it.each(["pull_request", "merge_group", "push"])(
    "refuses a %s without a commit to compare with",
    (eventName) => {
      const { status, stderr } = check({ eventName, baseSha: "" });

      expect(status).not.toBe(0);
      expect(stderr).toContain("BASE_SHA");
    },
  );
});

describe("the nightly check", () => {
  it("runs every check that needs no commit to compare with", () => {
    expect(check({ ...NIGHTLY, checks: FAILING })).toMatchObject({
      status: 1,
      refused: [
        "Node version",
        "Bun version",
        "Kotlin tests",
        "Typecheck",
        "Design lint",
        "Design tokens",
        "ffmpeg version",
        "Production build",
        "Overall coverage",
      ],
    });
  });

  it("passes when those checks pass", () => {
    expect(check(NIGHTLY)).toMatchObject({ status: 0, refused: [] });
  });

  it("names the nightly's workflow file for a forgotten Node or Bun bump", () => {
    const { refused, stdout } = check({
      ...NIGHTLY,
      checks: { ...PASSING, pinnedNode: "0.0.1", pinnedBun: "2.0.0" },
    });

    expect(refused).toEqual(["Node version", "Bun version"]);
    expect(stdout.match(/Set the version in .+/g)).toEqual([
      "Set the version in .github/workflows/nightly.yml.",
      "Set the version in .github/workflows/nightly.yml.",
    ]);
  });
});
