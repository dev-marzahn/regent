#!/usr/bin/env node
import { appendFileSync, existsSync, readFileSync } from "node:fs";
import { isAbsolute, relative } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

function normalizeFilePath(filePath, cwd) {
  const normalized = isAbsolute(filePath) ? relative(cwd, filePath) : filePath;
  return normalized.split("\\").join("/");
}

function firstLine(text) {
  return String(text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .find(Boolean);
}

function escapeCell(value) {
  return String(value ?? "")
    .replace(/\|/g, "\\|")
    .replace(/</g, "&lt;")
    .replace(/\r?\n/g, " ");
}

export function extractVitestFailures(report, cwd = process.cwd()) {
  const failures = [];
  const results = Array.isArray(report?.testResults) ? report.testResults : [];

  for (const file of results) {
    const rel = normalizeFilePath(String(file.name ?? "(unknown file)"), cwd);
    const assertions = Array.isArray(file.assertionResults) ? file.assertionResults : [];
    const failedAssertions = assertions.filter((assertion) => assertion.status === "failed");

    if (failedAssertions.length > 0) {
      for (const assertion of failedAssertions) {
        failures.push({
          file: rel,
          name: assertion.fullName || assertion.title || "(unnamed test)",
        });
      }
    } else if (file.status === "failed") {
      failures.push({
        file: rel,
        name: firstLine(file.message) || "suite/hook failed",
      });
    }
  }

  return failures;
}

export function extractSmokeFindings(smokeReport) {
  const rawFindings = Array.isArray(smokeReport?.findings) ? smokeReport.findings : [];
  return rawFindings.map((finding) => ({
    route: String(finding.route ?? ""),
    viewport: String(finding.viewport ?? ""),
    check: String(finding.check ?? ""),
    detail: String(finding.detail ?? ""),
    extra: String(finding.extra ?? ""),
  }));
}

function unlistedFailureLine({ job, report, items, hasReport, reportedFailure = false }) {
  if (!hasReport) {
    return `- ${job} failed without producing a ${report}.`;
  }
  if (reportedFailure) {
    return `- The ${report} reported failure without listing any ${items}.`;
  }
  return `- ${job} failed, though the ${report} listed no ${items}.`;
}

export function renderNightlyFailureSummary({
  commit = "",
  vitestReports = [],
  smokeReport = null,
  jobOutcomes = {},
  cwd = process.cwd(),
}) {
  const shortCommit = commit ? ` (${commit.slice(0, 8)})` : "";
  const lines = [`## Nightly failed${shortCommit}`, "", "Nothing was published.", ""];

  const allFailures = [];
  for (const report of vitestReports) {
    allFailures.push(...extractVitestFailures(report, cwd));
  }
  const vitestReportedFailure = vitestReports.some((report) => report?.success === false);

  if (allFailures.length > 0 || vitestReportedFailure || jobOutcomes.heavyTests === "failure") {
    lines.push("### Failing tests", "");
    if (allFailures.length > 0) {
      for (const failure of allFailures) {
        lines.push(`- \`${failure.file}\` :: ${failure.name}`);
      }
    } else {
      lines.push(
        unlistedFailureLine({
          job: "Heavy tests job",
          report: "Vitest JSON report",
          items: "failing tests",
          hasReport: vitestReports.length > 0,
          reportedFailure: vitestReportedFailure,
        }),
      );
    }
    lines.push("");
  }

  const smokeFindings = smokeReport ? extractSmokeFindings(smokeReport) : [];
  const smokeReportedFailure = smokeReport?.passed === false;

  if (smokeFindings.length > 0 || smokeReportedFailure || jobOutcomes.smoke === "failure") {
    lines.push("### UI smoke findings", "");
    if (smokeFindings.length > 0) {
      lines.push("| Route | Viewport | Check | Issue | Details |", "|---|---|---|---|---|");
      for (const finding of smokeFindings) {
        lines.push(
          `| \`${escapeCell(finding.route)}\` | ${escapeCell(finding.viewport)} | ${escapeCell(finding.check)} | ${escapeCell(finding.detail)} | ${escapeCell(finding.extra)} |`,
        );
      }
    } else {
      lines.push(
        unlistedFailureLine({
          job: "UI smoke job",
          report: "smoke report",
          items: "findings",
          hasReport: Boolean(smokeReport),
          reportedFailure: smokeReportedFailure,
        }),
      );
    }
    lines.push("");
  }

  return lines.join("\n");
}

function readJsonIfExists(filePath) {
  if (!filePath || !existsSync(filePath)) return null;
  return JSON.parse(readFileSync(filePath, "utf8"));
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      commit: { type: "string", default: "" },
      vitest: { type: "string", multiple: true, default: [] },
      smoke: { type: "string" },
      "heavy-outcome": { type: "string", default: "" },
      "smoke-outcome": { type: "string", default: "" },
    },
  });

  const vitestReports = values.vitest.map(readJsonIfExists).filter(Boolean);
  const smokeReport = readJsonIfExists(values.smoke);
  const summary = renderNightlyFailureSummary({
    commit: values.commit,
    vitestReports,
    smokeReport,
    jobOutcomes: {
      heavyTests: values["heavy-outcome"],
      smoke: values["smoke-outcome"],
    },
  });

  console.log(summary);
  if (process.env.GITHUB_STEP_SUMMARY) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${summary}\n`);
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2));
}
