import { execFileSync } from "node:child_process";
import { chmodSync, copyFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, matchesGlob, relative, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { testedOutsideTheImportGraph } from "../setup/testedOutsideTheImportGraph.js";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";
import { sourceFiles } from "./helpers/sourceFiles.js";

isolateGitEnv();

const ROOT = resolve(import.meta.dirname, "../..");
const REQUIRED_PATH = /\brequire(?:\.resolve)?\(\s*["'](\.\.\/[^"']+)["']/g;
const SCRIPT_PATH =
  /\b(?:join|resolve)\((?:[^()"']*,\s*)?["'](?:\.\.\/)*(scripts\/[^"']+\.\w+)["']/g;
const RUN_ONLY_BY_SLOW_TESTS = ["scripts/ci/check-channel.sh"];

function filesRequiredBy({ file, source }) {
  const { resolve: resolveFrom } = createRequire(file);
  return [...source.matchAll(REQUIRED_PATH)].map(([, path]) => relative(ROOT, resolveFrom(path)));
}

function scriptsRunWithoutImportBy({ source }) {
  return [...source.matchAll(SCRIPT_PATH)]
    .map(([, path]) => path)
    .filter((path) => !source.includes(`from "../../${path}"`));
}

function missingFromTheList(files) {
  return [...files].filter(
    (file) => !testedOutsideTheImportGraph.some((pattern) => matchesGlob(file, pattern)),
  );
}

function testCommandAfterDeleting(deleted) {
  const cwd = mkdtempSync(join(tmpdir(), "check-changed-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const executable = (path, body) => {
    writeFileSync(join(cwd, path), `#!/bin/sh\n${body}\n`);
    chmodSync(join(cwd, path), 0o755);
  };
  const git = (...args) =>
    execFileSync(
      "git",
      [
        "-c",
        "user.name=test",
        "-c",
        "user.email=test@example.org",
        "-c",
        "commit.gpgsign=false",
        ...args,
      ],
      { cwd },
    );
  for (const dir of ["bin", "scripts/ci", "tests/unit/helpers"])
    mkdirSync(join(cwd, dir), { recursive: true });
  copyFileSync(join(ROOT, "scripts/ci/check-changed.sh"), join(cwd, "scripts/ci/check-changed.sh"));
  executable("scripts/ci/lint-changed.sh", "exit 0");
  executable("bin/bun", 'echo "$*"');
  executable("bin/node", "exit 0");
  writeFileSync(join(cwd, deleted), "");
  git("init", "-q");
  git("add", ".");
  git("commit", "-qm", "base");
  git("rm", "-q", deleted);
  git("commit", "-qm", "delete");

  const output = execFileSync("bash", ["scripts/ci/check-changed.sh", "HEAD~1"], {
    cwd,
    encoding: "utf8",
    env: { ...process.env, PATH: `${join(cwd, "bin")}:${process.env.PATH}` },
  });
  return output.split("\n").find((line) => line.startsWith("run test:fast"));
}

describe("the local check", () => {
  it.each(["scripts/ci/tool.mjs", "tests/unit/helpers/shared.js"])(
    "runs every fast test after %s is deleted",
    (deleted) => {
      expect(testCommandAfterDeleting(deleted)).not.toContain("--changed ");
    },
  );

  it("runs only the reached tests after a test file is deleted", () => {
    expect(testCommandAfterDeleting("tests/unit/old.test.js")).toContain("--changed HEAD~1");
  });

  it("runs every fast test for a file that tests load with require()", () => {
    const loaders = sourceFiles(
      import.meta.glob(["../**/*.js", "../../src/mitm/**/*.js"], { query: "?raw" }),
    );
    const required = new Set(loaders.flatMap(filesRequiredBy));

    expect(required).toContain("src/lib/appDir.cjs");
    expect(missingFromTheList(required)).toEqual([]);
  });

  it("runs every fast test for a script that a fast test runs as a process", () => {
    const tests = sourceFiles(import.meta.glob("../**/*.test.js", { query: "?raw" }));
    const scripts = new Set(tests.flatMap(scriptsRunWithoutImportBy));

    expect(scripts).toContain("scripts/build-kotlin.mjs");
    expect(missingFromTheList(scripts)).toEqual(RUN_ONLY_BY_SLOW_TESTS);
  });
});
