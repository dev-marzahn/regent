import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { safeApply } from "../../open-sse/rtk/applyFilter.js";
import { autoDetectFilter } from "../../open-sse/rtk/autodetect.js";
import { DETECT_WINDOW, MIN_COMPRESS_SIZE } from "../../open-sse/rtk/constants.js";
import { buildOutput } from "../../open-sse/rtk/filters/buildOutput.js";
import { gitDiff } from "../../open-sse/rtk/filters/gitDiff.js";
import { gitLog } from "../../open-sse/rtk/filters/gitLog.js";
import { gitStatus } from "../../open-sse/rtk/filters/gitStatus.js";
import { compressMessages } from "../../open-sse/rtk/index.js";

function buildToolBody(content, extra = {}) {
  return {
    messages: [
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: "id1", content, ...extra }],
      },
    ],
  };
}

describe("buildOutput autodetection and filter priority", () => {
  it("detects npm install and cargo build output (spaces, tabs, bare, CRLF)", () => {
    const npm = [
      "npm warn deprecated har-validator@5.1.5: unsupported",
      "added 47 packages, and audited 48 packages in 13s",
    ].join("\r\n");
    expect(autoDetectFilter(npm)).toBe(buildOutput);

    for (const prefix of ["   ", "\t", ""]) {
      const cargo = [
        `${prefix}Compiling proc-macro2 v1.0.95`,
        `${prefix}Compiling quote v1.0.40`,
        `${prefix}Finished dev in 1.2s`,
      ].join("\n");
      expect(autoDetectFilter(cargo)).toBe(buildOutput);
    }
  });

  it("keeps git-status higher priority than build-output and leaves git-diff and git-log uncompressed", () => {
    const diffWithBuild = [
      "diff --git a/Cargo.toml b/Cargo.toml",
      "index abc..def 100644",
      "--- a/Cargo.toml",
      "+++ b/Cargo.toml",
      "@@ -1,2 +1,2 @@",
      '-version = "0.1.0"',
      '+version = "0.2.0"',
      "   Compiling foo v0.1.0",
    ].join("\n");
    expect(autoDetectFilter(diffWithBuild)).toBeNull();

    const statusWithBuild = [
      "On branch main",
      "Changes not staged for commit:",
      "\tmodified:   Cargo.toml",
      "   Compiling foo v0.1.0",
    ].join("\n");
    expect(autoDetectFilter(statusWithBuild)).toBe(gitStatus);

    const logWithDiff = [
      "commit abc1234def5678abc1234def5678abc1234def5",
      "Author: Dev One <dev1@example.com>",
      "Date:   Sun Jul 6 10:00:00 2026 +0700",
      "",
      "    Add auth middleware",
      "",
      "diff --git a/src/auth.js b/src/auth.js",
      "--- a/src/auth.js",
      "+++ b/src/auth.js",
      "@@ -1 +1 @@",
      "+new line",
    ].join("\n");
    expect(autoDetectFilter(logWithDiff)).toBeNull();
  });

  it("detects porcelain git status (workdir-only, staged, mixed) without matching cargo lines", () => {
    expect(autoDetectFilter(" M src/a.js\n M src/b.js\n D src/c.js\n?? new.js")).toBe(gitStatus);
    expect(autoDetectFilter("M  src/a.js\nA  src/new.js\n?? untracked.js\nM  src/b.js")).toBe(
      gitStatus,
    );
    expect(
      autoDetectFilter("M  src/staged.js\n M src/workdir.js\n?? new.js\nA  src/added.js"),
    ).toBe(gitStatus);
    expect(gitStatus(" M src/a.js\n M src/b.js\n D src/c.js")).toContain("Modified: 3 files");
    expect(
      autoDetectFilter("   Compiling proc-macro2 v1.0.95\n   Compiling unicode-ident v1.0.18"),
    ).not.toBe(gitStatus);
  });

  it("respects DETECT_WINDOW and ignores plain prose or indented JS code", () => {
    const pastWindow = `${"x".repeat(DETECT_WINDOW + 100)}\n   Compiling foo v0.1.0\n    Finished release in 1.2s`;
    expect(autoDetectFilter(pastWindow)).not.toBe(buildOutput);

    const atStart = `   Compiling foo v0.1.0\n${"y".repeat(2000)}`;
    expect(autoDetectFilter(atStart)).toBe(buildOutput);

    const userCode = [
      "function logWarning() {",
      "  console.log('npm warn this is a warning');",
      "  return true;",
      "}",
      "function logError() {",
      "  console.log('npm error something bad');",
      "}",
    ].join("\n");
    expect(autoDetectFilter(userCode)).not.toBe(buildOutput);
    expect(autoDetectFilter("Hello world\nThis is a normal message")).not.toBe(buildOutput);
  });
});

function buildCargoCompilingInput(count) {
  const lines = Array.from({ length: count }, (_, i) => `   Compiling pkg${i} v0.1.0`);
  lines.push("    Finished dev in 1.2s");
  return lines.join("\n");
}

describe("buildOutput compression and safety", () => {
  it("keeps a single Compiling line verbatim and summarizes 2..9 cargo Compiling lines", () => {
    const single = buildCargoCompilingInput(1);
    expect(buildOutput(single)).toBe(single);

    return fc.assert(
      fc.property(fc.integer({ min: 2, max: 9 }), (count) => {
        const input = buildCargoCompilingInput(count);
        const out = buildOutput(input);
        expect(out).toContain(`Compiled ${count} packages`);
        expect(out).toContain("Finished");
        expect(out.length).toBeLessThan(input.length);
      }),
      { numRuns: 8 },
    );
  });

  it("compresses 10..200 cargo Compiling lines to under half the input length", () => {
    return fc.assert(
      fc.property(fc.integer({ min: 10, max: 200 }), (count) => {
        const input = buildCargoCompilingInput(count);
        const out = buildOutput(input);
        expect(out).toContain(`Compiled ${count} packages`);
        expect(out).toContain("Finished");
        expect(out.length).toBeLessThan(input.length * 0.5);
      }),
      { numRuns: 15 },
    );
  });

  it("caps npm deprecations at 3 verbatim plus a count of the rest", () => {
    return fc.assert(
      fc.property(fc.integer({ min: 4, max: 25 }), (count) => {
        const lines = Array.from(
          { length: count },
          (_, i) => `npm warn deprecated pkg${i}@1.0.0: reason ${i}`,
        );
        lines.push("added 5 packages");
        const out = buildOutput(lines.join("\n"));
        expect(out).toContain("pkg0@1.0.0");
        expect(out).toContain("pkg2@1.0.0");
        expect(out).not.toContain(`pkg${count - 1}@1.0.0`);
        expect(out).toContain(`... +${count - 3} more deprecated packages`);
      }),
      { numRuns: 15 },
    );
  });

  it("caps generic npm warnings at 5 verbatim plus a count of the rest", () => {
    return fc.assert(
      fc.property(fc.integer({ min: 6, max: 25 }), (count) => {
        const lines = Array.from({ length: count }, (_, i) => `npm warn config foo${i} something`);
        const out = buildOutput(lines.join("\n"));
        expect(out).toContain("npm warn config foo0");
        expect(out).toContain("npm warn config foo4");
        expect(out).not.toContain(`npm warn config foo${count - 1}`);
        expect(out).toContain(`... +${count - 5} more warnings`);
      }),
      { numRuns: 15 },
    );
  });

  it("preserves npm ERR! lines verbatim alongside build output", () => {
    const input = [
      "npm warn deprecated old@1.0.0: old",
      "npm ERR! code ENOENT",
      "npm ERR! syscall open",
      "npm ERR! path /tmp/foo",
    ].join("\n");
    const out = buildOutput(input);
    expect(out).toContain("npm ERR! code ENOENT");
    expect(out).toContain("npm ERR! syscall open");
    expect(out).toContain("npm ERR! path /tmp/foo");
  });

  it("preserves cargo error context verbatim", () => {
    const cargoErr = [
      "   Compiling my-app v0.1.0",
      "error[E0432]: unresolved import `foo::bar`",
      " --> src/main.rs:2:5",
      "  |",
      "2 | use foo::bar;",
      "  |     ^^^^^^^^ no `bar` in `foo`",
      "",
      "error: aborting due to previous error",
      'error: could not compile `my-app` (bin "my-app") due to previous error',
    ].join("\n");
    const cargoOut = buildOutput(cargoErr);
    expect(cargoOut).toContain("error[E0432]");
    expect(cargoOut).toContain("use foo::bar");
    expect(cargoOut).toContain("no `bar`");
    expect(cargoOut).toContain("error: could not compile");
  });

  it("preserves maven warnings, errors, and BUILD FAILED", () => {
    const mavenOut = buildOutput(
      "[INFO] Scanning...\n[WARNING] Deprecated plugin\n[ERROR] Failed to execute goal\nBUILD FAILED",
    );
    expect(mavenOut).toContain("[WARNING] Deprecated plugin");
    expect(mavenOut).toContain("[ERROR] Failed to execute goal");
    expect(mavenOut).toContain("BUILD FAILED");
  });

  it("preserves yarn warnings and errors, cargo warnings, and success summaries", () => {
    const out = buildOutput(
      [
        "yarn warn package@1.0.0: unmet peer",
        "yarn error Command failed with exit code 1",
        "warning[W001]: unused variable",
        " --> src/lib.rs:3:5",
        "",
        "Successfully built 1 package",
      ].join("\n"),
    );
    expect(out).toContain("yarn warn package@1.0.0");
    expect(out).toContain("yarn error Command failed");
    expect(out).toContain("warning[W001]");
    expect(out).toContain("Successfully built 1 package");
  });

  it("summarizes cargo Downloading and Fetching lines", () => {
    expect(
      buildOutput("   Downloading foo v0.1.0\n   Downloading bar v0.2.0\nFetching baz"),
    ).toContain("Downloaded");
  });

  it("preserves standalone ERROR: lines", () => {
    expect(buildOutput("ERROR: Something failed")).toContain("ERROR: Something failed");
  });

  it("preserves unicode and emoji in deprecation warnings", () => {
    expect(buildOutput("npm warn deprecated 📦 foo@1.0.0: 🚫 old\nadded 1 package ✨")).toContain(
      "📦",
    );
  });

  it.each([
    ["empty string", "", ""],
    ["unrecognized text", "random text\nmore random", "random text\nmore random"],
    ["newlines only", "\n\n\n", "\n\n\n"],
  ])("returns fallback output for %s", (_label, input, expected) => {
    expect(buildOutput(input)).toBe(expected);
  });

  it("fails open via safeApply when input is null", () => {
    expect(safeApply(buildOutput, null)).toBeNull();
  });
});

describe("buildOutput integration with compressMessages", () => {
  const largeNpmOutput =
    "npm warn deprecated foo@1.0.0: deprecation warning\n".repeat(20) +
    "added 47 packages, and audited 48 packages in 13s\n4 vulnerabilities (2 moderate, 2 critical)";

  it("compresses large npm output above MIN_COMPRESS_SIZE", () => {
    expect(largeNpmOutput.length).toBeGreaterThan(MIN_COMPRESS_SIZE);
    const body = buildToolBody(largeNpmOutput);
    const stats = compressMessages(body, true);
    expect(stats.hits).toHaveLength(1);
    expect(stats.hits[0].filter).toBe("build-output");
    expect(stats.bytesAfter).toBeLessThan(stats.bytesBefore);
    expect(body.messages[0].content[0].content).toContain("... +17 more deprecated packages");
  });

  it("skips output smaller than MIN_COMPRESS_SIZE", () => {
    const small = "npm warn deprecated foo\nadded 1 package";
    expect(small.length).toBeLessThan(MIN_COMPRESS_SIZE);
    const smallBody = buildToolBody(small);
    expect(compressMessages(smallBody, true).hits).toHaveLength(0);
    expect(smallBody.messages[0].content[0].content).toBe(small);
  });

  it("skips tool_result marked with is_error", () => {
    const errBody = buildToolBody(largeNpmOutput, { is_error: true });
    expect(compressMessages(errBody, true).hits).toHaveLength(0);
    expect(errBody.messages[0].content[0].content).toBe(largeNpmOutput);
  });

  it("never grows output when input consists only of npm ERR! lines", () => {
    const allErrors = "npm ERR! error line 1\nnpm ERR! error line 2\n".repeat(20);
    const allErrorsBody = buildToolBody(allErrors);
    compressMessages(allErrorsBody, true);
    expect(allErrorsBody.messages[0].content[0].content.length).toBeLessThanOrEqual(
      allErrors.length,
    );
  });
});
