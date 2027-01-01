// @module-tag kind/slow
// @module-tag feature/tooling
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { Window } from "happy-dom";
import { afterEach, expect, it } from "vite-plus/test";

const REPO = resolve(import.meta.dirname, "../..");

const CONFIG = `export default {
  test: { globals: true, include: ["*.test.js"], tags: [{ name: "kind/live" }] },
};`;

const MIXED_TESTS = `
describe("heavy", { tags: ["kind/live"] }, () => {
  it("passes", () => {});
  it("fails", () => { throw new Error("planted"); });
  it.skip("needs a credential", () => {});
});
describe("fast", () => {
  it("passes", () => {});
  it("fails", () => { throw new Error("planted"); });
  it.todo("is not written yet");
});
`;

const FILES = {
  "vitest.config.mjs": CONFIG,
  "mixed.test.js": MIXED_TESTS,
  "only-fast.test.js": `it("runs alone", () => {});`,
  "only-heavy.test.js": `it("runs alone at night", { tags: ["kind/live"] }, () => {});`,
  "broken.test.js": `throw new Error("does not load");`,
};

let project;

afterEach(() => rmSync(project, { recursive: true, force: true }));

function runTests(...filterArguments) {
  project = mkdtempSync(join(tmpdir(), "tier-junit-"));
  for (const [name, text] of Object.entries(FILES)) writeFileSync(join(project, name), text);
  const reportFile = join(project, "junit.xml");
  const { status, stderr } = spawnSync(
    process.execPath,
    [
      join(REPO, "node_modules/vitest/vitest.mjs"),
      "run",
      `--root=${project}`,
      ...filterArguments,
      `--reporter=${join(REPO, "scripts/ci/tier-junit-reporter.mjs")}`,
      `--outputFile.junit=${reportFile}`,
    ],
    { cwd: REPO, encoding: "utf8" },
  );
  return { status, stderr, reportFile };
}

function reportedOutcomes(tagsFilter) {
  const { status, stderr, reportFile } = runTests(`--tagsFilter=${tagsFilter}`);
  expect(status, stderr).toBe(1);
  const report = new new Window().DOMParser().parseFromString(
    readFileSync(reportFile, "utf8"),
    "application/xml",
  );
  return [...report.querySelectorAll("testcase")]
    .map((testCase) => [testCase.getAttribute("name"), outcomeOf(testCase)])
    .sort(([name], [otherName]) => name.localeCompare(otherName));
}

function outcomeOf(testCase) {
  const outcomes = [];
  if (testCase.querySelector("failure")) outcomes.push("failed");
  if (testCase.querySelector("skipped")) outcomes.push("skipped");
  return outcomes.join(" and ") || "passed";
}

it("reports a heavy run's tests and files that don't load, but no fast test", () => {
  expect(reportedOutcomes("kind/*")).toEqual([
    ["broken.test.js", "failed"],
    ["heavy > fails", "failed"],
    ["heavy > needs a credential", "skipped"],
    ["heavy > passes", "passed"],
    ["runs alone at night", "passed"],
  ]);
});

it("reports a fast run's tests and files that don't load, but no heavy test", () => {
  expect(reportedOutcomes("!kind/*")).toEqual([
    ["broken.test.js", "failed"],
    ["fast > fails", "failed"],
    ["fast > is not written yet", "skipped"],
    ["fast > passes", "passed"],
    ["runs alone", "passed"],
  ]);
});

it.each([
  { filterArguments: ["--tagsFilter=!(kind/*)"], named: "!(kind/*)" },
  { filterArguments: [], named: "none" },
])("refuses a run whose tier it can't tell: filter $named", ({ filterArguments, named }) => {
  const { status, stderr } = runTests(...filterArguments);
  expect(status).toBe(1);
  expect(stderr).toContain(`but got: ${named}`);
});
