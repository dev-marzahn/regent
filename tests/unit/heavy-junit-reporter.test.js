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
  it("is not selected", () => {});
  it.todo("is not written yet");
});
`;

const FAST_TESTS = `it("is not selected either", () => {});`;
const BROKEN_FILE = `throw new Error("does not load");`;

let project;

afterEach(() => rmSync(project, { recursive: true, force: true }));

function runHeavyTests(files) {
  project = mkdtempSync(join(tmpdir(), "heavy-junit-"));
  for (const [name, text] of Object.entries(files)) writeFileSync(join(project, name), text);
  const reportFile = join(project, "junit.xml");
  const run = spawnSync(
    process.execPath,
    [
      join(REPO, "node_modules/vitest/vitest.mjs"),
      "run",
      `--root=${project}`,
      "--tagsFilter=kind/*",
      `--reporter=${join(REPO, "scripts/ci/heavy-junit-reporter.mjs")}`,
      `--outputFile.junit=${reportFile}`,
    ],
    { cwd: REPO, encoding: "utf8" },
  );
  expect(run.status, run.stderr).toBe(1);
  return new new Window().DOMParser().parseFromString(
    readFileSync(reportFile, "utf8"),
    "application/xml",
  );
}

function outcomeOf(testCase) {
  if (testCase.querySelector("failure")) return "failed";
  return testCase.querySelector("skipped") ? "skipped" : "passed";
}

it("reports heavy tests and files that don't load, but no test the filter left out", () => {
  const report = runHeavyTests({
    "vitest.config.mjs": CONFIG,
    "mixed.test.js": MIXED_TESTS,
    "fast.test.js": FAST_TESTS,
    "broken.test.js": BROKEN_FILE,
  });

  const outcomes = [...report.querySelectorAll("testcase")].map((testCase) => [
    testCase.getAttribute("name"),
    outcomeOf(testCase),
  ]);
  expect(outcomes).toEqual([
    ["broken.test.js", "failed"],
    ["heavy > passes", "passed"],
    ["heavy > fails", "failed"],
    ["heavy > needs a credential", "skipped"],
  ]);
});
