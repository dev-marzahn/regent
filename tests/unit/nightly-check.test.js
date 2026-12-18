import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vite-plus/test";
import { decideNightlyRun, parseRemoteTagCommit } from "../../scripts/ci/nightly-check.mjs";

const script = path.join(import.meta.dirname, "../../scripts/ci/nightly-check.mjs");
const SHA_A = "1111111111111111111111111111111111111111";
const SHA_B = "2222222222222222222222222222222222222222";
const TAG_OBJ_SHA = "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";

describe("parseRemoteTagCommit", () => {
  it("resolves lightweight tags and prefers peeled commits for annotated tags", () => {
    expect(parseRemoteTagCommit(`${SHA_A}\trefs/tags/nightly\n`)).toBe(SHA_A);
    expect(
      parseRemoteTagCommit(
        `${TAG_OBJ_SHA}\trefs/tags/nightly\n${SHA_B}\trefs/tags/nightly^{}\n`,
      ),
    ).toBe(SHA_B);
    expect(parseRemoteTagCommit("")).toBe(null);
  });
});

describe("decideNightlyRun", () => {
  it("skips with a one-line summary when master matches the nightly tag", () => {
    const decision = decideNightlyRun({ headCommit: SHA_A, nightlyCommit: SHA_A });
    expect(decision).toEqual({
      shouldRun: false,
      commit: SHA_A,
      summary: "Nightly skipped: master is still at 11111111 (matches nightly tag).",
    });
  });

  it("runs when master moved past the nightly tag", () => {
    const decision = decideNightlyRun({ headCommit: SHA_B, nightlyCommit: SHA_A });
    expect(decision.shouldRun).toBe(true);
    expect(decision.commit).toBe(SHA_B);
    expect(decision.summary).toContain("11111111");
    expect(decision.summary).toContain("22222222");
  });

  it("runs when no nightly tag exists yet", () => {
    const noTag = decideNightlyRun({ headCommit: SHA_A, nightlyCommit: null });
    expect(noTag).toEqual({
      shouldRun: true,
      commit: SHA_A,
      summary: "Nightly running: no existing nightly tag; testing master at 11111111.",
    });
  });

  it("rejects an invalid head commit SHA", () => {
    expect(() => decideNightlyRun({ headCommit: "not-a-sha", nightlyCommit: SHA_A })).toThrow();
  });
});

describe("nightly-check CLI", () => {
  it("writes GITHUB_OUTPUT and GITHUB_STEP_SUMMARY on skip and omits step summary on run", () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "nightly-check-"));
    const outFile = path.join(dir, "output.txt");
    const summaryFile = path.join(dir, "summary.md");
    try {
      const skipped = execFileSync(
        process.execPath,
        [script, "--head", SHA_A, "--nightly", SHA_A],
        {
          encoding: "utf8",
          env: { ...process.env, GITHUB_OUTPUT: outFile, GITHUB_STEP_SUMMARY: summaryFile },
        },
      );
      expect(skipped.trim()).toBe(
        "Nightly skipped: master is still at 11111111 (matches nightly tag).",
      );
      expect(fs.readFileSync(outFile, "utf8")).toBe(`should_run=false\ncommit=${SHA_A}\n`);
      expect(fs.readFileSync(summaryFile, "utf8").trim()).toBe(
        "Nightly skipped: master is still at 11111111 (matches nightly tag).",
      );

      fs.writeFileSync(outFile, "");
      fs.writeFileSync(summaryFile, "");

      execFileSync(process.execPath, [script, "--head", SHA_B, "--nightly", SHA_A], {
        encoding: "utf8",
        env: { ...process.env, GITHUB_OUTPUT: outFile, GITHUB_STEP_SUMMARY: summaryFile },
      });
      expect(fs.readFileSync(outFile, "utf8")).toBe(`should_run=true\ncommit=${SHA_B}\n`);
      expect(fs.readFileSync(summaryFile, "utf8")).toBe("");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });
});
