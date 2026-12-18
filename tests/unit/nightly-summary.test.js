import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import {
  extractSmokeFindings,
  extractVitestFailures,
  renderNightlyFailureSummary,
} from "../../scripts/ci/nightly-summary.mjs";

const script = path.join(import.meta.dirname, "../../scripts/ci/nightly-summary.mjs");
const COMMIT = "3333333333333333333333333333333333333333";

function realHookAndLoadErrorReport(cwd) {
  return {
    numTotalTestSuites: 4,
    numPassedTestSuites: 0,
    numFailedTestSuites: 4,
    numPendingTestSuites: 0,
    numTotalTests: 2,
    numPassedTests: 1,
    numFailedTests: 0,
    numPendingTests: 1,
    numTodoTests: 0,
    startTime: 1797555162201,
    success: false,
    testResults: [
      {
        assertionResults: [
          {
            ancestorTitles: ["suite with failing beforeAll"],
            fullName: "suite with failing beforeAll skipped test",
            status: "skipped",
            title: "skipped test",
            failureMessages: [],
            meta: {},
            tags: [],
            benchmarks: [],
          },
          {
            ancestorTitles: ["suite with failing afterAll"],
            fullName: "suite with failing afterAll passes before afterAll fails",
            status: "passed",
            title: "passes before afterAll fails",
            duration: 0.5,
            failureMessages: [],
            meta: {},
            tags: [],
            benchmarks: [],
          },
        ],
        startTime: 1797555162279,
        endTime: 1797555162279.5,
        status: "failed",
        message: "",
        name: path.join(cwd, "tests/unit/hook.test.js"),
      },
      {
        assertionResults: [],
        startTime: 1797555162201,
        endTime: 1797555162201,
        status: "failed",
        message: `Cannot find module './does-not-exist-anywhere.js' imported from ${path.join(cwd, "tests/unit/load-error.test.js")}`,
        name: path.join(cwd, "tests/unit/load-error.test.js"),
      },
    ],
  };
}

function sampleAssertionFailureReport(cwd) {
  return {
    numPassedTests: 1,
    numFailedTests: 2,
    success: false,
    testResults: [
      {
        name: path.join(cwd, "tests/unit/alpha.test.js"),
        status: "failed",
        message: "",
        assertionResults: [
          { fullName: "alpha passes cleanly", status: "passed" },
          { fullName: "alpha refuses expired token", status: "failed" },
        ],
      },
      {
        name: path.join(cwd, "tests/e2e/beta.test.js"),
        status: "failed",
        message: "",
        assertionResults: [{ fullName: "beta streams response", status: "failed" }],
      },
    ],
  };
}

describe("extractVitestFailures", () => {
  it("names files with failing beforeAll/afterAll hooks and load errors from real Vitest JSON", () => {
    const cwd = "/repo/regent";
    const failures = extractVitestFailures(realHookAndLoadErrorReport(cwd), cwd);
    expect(failures).toEqual([
      { file: "tests/unit/hook.test.js", name: "suite/hook failed" },
      {
        file: "tests/unit/load-error.test.js",
        name: "Cannot find module './does-not-exist-anywhere.js' imported from /repo/regent/tests/unit/load-error.test.js",
      },
    ]);
  });

  it("lists every failing test assertion with relative paths", () => {
    const cwd = "/repo/regent";
    const failures = extractVitestFailures(sampleAssertionFailureReport(cwd), cwd);
    expect(failures).toEqual([
      { file: "tests/unit/alpha.test.js", name: "alpha refuses expired token" },
      { file: "tests/e2e/beta.test.js", name: "beta streams response" },
    ]);
  });
});

describe("extractSmokeFindings", () => {
  it("returns normalized smoke findings", () => {
    expect(extractSmokeFindings({ findings: [] })).toEqual([]);
    expect(
      extractSmokeFindings({
        findings: [
          {
            route: "/dashboard/usage",
            viewport: "mobile",
            check: "overflow",
            detail: "scrollWidth 412 > 375",
            extra: "table.usage",
          },
        ],
      }),
    ).toEqual([
      {
        route: "/dashboard/usage",
        viewport: "mobile",
        check: "overflow",
        detail: "scrollWidth 412 > 375",
        extra: "table.usage",
      },
    ]);
  });
});

describe("renderNightlyFailureSummary", () => {
  it("names every failing test, hook failure, load error, and smoke finding and states nothing was published", () => {
    const cwd = "/repo/regent";
    const markdown = renderNightlyFailureSummary({
      commit: COMMIT,
      vitestReports: [sampleAssertionFailureReport(cwd), realHookAndLoadErrorReport(cwd)],
      smokeReport: {
        findings: [
          {
            route: "/dashboard/usage",
            viewport: "mobile",
            check: "overflow",
            detail: "scrollWidth 412 > 375",
            extra: "table.usage",
          },
        ],
      },
      jobOutcomes: { heavyTests: "failure", smoke: "failure" },
      cwd,
    });

    expect(markdown).toContain("## Nightly failed (33333333)");
    expect(markdown).toContain("Nothing was published.");
    expect(markdown).toContain("- `tests/unit/alpha.test.js` :: alpha refuses expired token");
    expect(markdown).toContain("- `tests/e2e/beta.test.js` :: beta streams response");
    expect(markdown).toContain("- `tests/unit/hook.test.js` :: suite/hook failed");
    expect(markdown).toContain(
      "- `tests/unit/load-error.test.js` :: Cannot find module './does-not-exist-anywhere.js' imported from /repo/regent/tests/unit/load-error.test.js",
    );
    expect(markdown).not.toContain("alpha passes cleanly");
    expect(markdown).toContain(
      "| `/dashboard/usage` | mobile | overflow | scrollWidth 412 > 375 | table.usage |",
    );
  });

  it("distinguishes a Vitest report with success=false and no listed failures from a missing report", () => {
    const emptyRed = renderNightlyFailureSummary({
      commit: COMMIT,
      vitestReports: [{ success: false, testResults: [] }],
      smokeReport: { findings: [] },
      jobOutcomes: { heavyTests: "failure", smoke: "failure" },
    });

    expect(emptyRed).toContain(
      "The Vitest JSON report reported failure without listing any failing tests.",
    );
    expect(emptyRed).not.toContain("without producing a Vitest JSON report");
    expect(emptyRed).toContain("UI smoke job failed, though the smoke report listed no findings.");
    expect(emptyRed).not.toContain("without producing a smoke report");

    const missing = renderNightlyFailureSummary({
      commit: COMMIT,
      vitestReports: [],
      smokeReport: null,
      jobOutcomes: { heavyTests: "failure", smoke: "failure" },
    });

    expect(missing).toContain("Heavy tests job failed without producing a Vitest JSON report.");
    expect(missing).toContain("UI smoke job failed without producing a smoke report.");
  });
});

describe("nightly-summary CLI", () => {
  it("reads Vitest and smoke JSON files and appends the failure summary to GITHUB_STEP_SUMMARY", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-summary-"));
    const vitestPath = path.join(dir, "vitest.json");
    const smokePath = path.join(dir, "report.json");
    const summaryPath = path.join(dir, "step-summary.md");
    fs.writeFileSync(vitestPath, JSON.stringify(realHookAndLoadErrorReport(process.cwd())));
    fs.writeFileSync(
      smokePath,
      JSON.stringify({
        findings: [
          {
            route: "/dashboard/providers",
            viewport: "desktop",
            check: "console",
            detail: "TypeError: boom",
            extra: "",
          },
        ],
      }),
    );

    try {
      const stdout = execFileSync(
        process.execPath,
        [
          script,
          "--commit",
          COMMIT,
          "--vitest",
          vitestPath,
          "--smoke",
          smokePath,
          "--heavy-outcome",
          "failure",
          "--smoke-outcome",
          "failure",
        ],
        {
          encoding: "utf8",
          env: { ...process.env, GITHUB_STEP_SUMMARY: summaryPath },
        },
      );
      const written = fs.readFileSync(summaryPath, "utf8");
      expect(stdout).toContain("tests/unit/hook.test.js` :: suite/hook failed");
      expect(written).toContain("tests/unit/load-error.test.js");
      expect(written).toContain("/dashboard/providers");
      expect(written).toContain("TypeError: boom");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
