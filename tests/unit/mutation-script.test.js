import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { runMutation, selectMutableFiles } from "../../scripts/mutation.mjs";

const repoRoot = resolve(import.meta.dirname, "../..");
const scriptPath = resolve(repoRoot, "scripts/mutation.mjs");
const runReal = process.env.RUN_REAL === "1";
const tempDirs = [];

function makeTempRepo() {
  const dir = mkdtempSync(join(tmpdir(), "regent-mutation-test-"));
  tempDirs.push(dir);
  return dir;
}

function touch(root, relPath) {
  const full = join(root, relPath);
  mkdirSync(resolve(full, ".."), { recursive: true });
  writeFileSync(full, "export const value = 1;\n");
}

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("selectMutableFiles", () => {
  it("keeps existing JS and TS source files, trims entries, and deduplicates", () => {
    const repo = makeTempRepo();
    touch(repo, "src/lib/auth/sameOrigin.js");
    touch(repo, "src/ui/Button.tsx");
    touch(repo, "open-sse/utils/proxyScope.js");

    const selected = selectMutableFiles(
      " ./src/lib/auth/sameOrigin.js , src/ui/Button.tsx, src/lib/auth/sameOrigin.js , open-sse/utils/proxyScope.js ",
      repo,
    );

    expect(selected).toEqual([
      "src/lib/auth/sameOrigin.js",
      "src/ui/Button.tsx",
      "open-sse/utils/proxyScope.js",
    ]);
  });

  it("drops missing files, directories, non-source files, root configs, generated registry index, and paths outside the repo", () => {
    const repo = makeTempRepo();
    touch(repo, "src/lib/ok.js");
    touch(repo, "src/lib/readme.md");
    touch(repo, "vite.config.ts");
    touch(repo, "stryker.config.mjs");
    touch(repo, "open-sse/providers/registry/index.js");
    mkdirSync(join(repo, "src/lib/dir.js"), { recursive: true });

    const selected = selectMutableFiles(
      [
        "src/lib/ok.js",
        "src/lib/missing.js",
        "src/lib/dir.js",
        "src/lib/readme.md",
        "vite.config.ts",
        "stryker.config.mjs",
        "open-sse/providers/registry/index.js",
        "../outside.js",
        "",
      ].join(","),
      repo,
    );

    expect(selected).toEqual(["src/lib/ok.js"]);
  });
});

describe("runMutation", () => {
  it("returns 0 without starting Stryker when MUTATION_FILES is unset, empty, or has no mutable files", () => {
    const repo = makeTempRepo();
    touch(repo, "README.md");

    expect(runMutation({}, repo)).toBe(0);
    expect(runMutation({ MUTATION_FILES: " , " }, repo)).toBe(0);
    expect(runMutation({ MUTATION_FILES: "README.md,missing.js" }, repo)).toBe(0);
    expect(existsSync(join(repo, ".stryker-tmp"))).toBe(false);
    expect(existsSync(join(repo, "reports"))).toBe(false);
  });

  it("exits 0 as a CLI process with no output or Stryker artifacts when MUTATION_FILES is unset or empty", () => {
    const repo = makeTempRepo();
    const envWithoutVar = { ...process.env };
    delete envWithoutVar.MUTATION_FILES;

    const unsetRun = spawnSync(process.execPath, [scriptPath], {
      cwd: repo,
      env: envWithoutVar,
      encoding: "utf8",
    });
    const emptyRun = spawnSync(process.execPath, [scriptPath], {
      cwd: repo,
      env: { ...envWithoutVar, MUTATION_FILES: "" },
      encoding: "utf8",
    });

    expect(unsetRun.status).toBe(0);
    expect(unsetRun.stdout).toBe("");
    expect(unsetRun.stderr).toBe("");
    expect(emptyRun.status).toBe(0);
    expect(emptyRun.stdout).toBe("");
    expect(emptyRun.stderr).toBe("");
    expect(existsSync(join(repo, ".stryker-tmp"))).toBe(false);
    expect(existsSync(join(repo, "reports"))).toBe(false);
  });

  it.skipIf(!runReal)(
    "runs Stryker on one source file and writes mutation.json holding mutants of that file only",
    () => {
      const target = "src/lib/auth/sameOrigin.js";
      const reportDir = makeTempRepo();
      const reportPath = join(reportDir, "mutation.json");

      const code = runMutation(
        { ...process.env, MUTATION_FILES: target, MUTATION_REPORT_DIR: reportDir },
        repoRoot,
      );

      expect(code).toBe(0);
      const report = JSON.parse(readFileSync(reportPath, "utf8"));
      expect(Object.keys(report.files)).toEqual([target]);
      expect(report.files[target].mutants.length).toBeGreaterThan(0);
    },
    60_000,
  );
});
