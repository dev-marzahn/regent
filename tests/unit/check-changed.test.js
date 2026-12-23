import { execFileSync } from "node:child_process";
import {
  chmodSync,
  copyFileSync,
  globSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join, matchesGlob, relative, resolve } from "node:path";
import { describe, expect, it, onTestFinished } from "vite-plus/test";
import { testedOutsideTheImportGraph } from "../setup/testedOutsideTheImportGraph.js";

const ROOT = resolve(import.meta.dirname, "../..");
const REQUIRED_PATH = /\brequire(?:\.resolve)?\(\s*["'](\.\.\/[^"']+)["']/g;
const SCRIPT_PATH =
  /\b(?:join|resolve)\((?:[^()"']*,\s*)?["'](?:\.\.\/)*(scripts\/[^"']+\.\w+)["']/g;
const RUN_ONLY_BY_SLOW_TESTS = ["scripts/ci/check-channel.sh"];
const ISOLATED_GIT_ENV = {
  ...Object.fromEntries(Object.entries(process.env).filter(([name]) => !name.startsWith("GIT_"))),
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_NOSYSTEM: "1",
};

function filesRequiredBy(file) {
  const { resolve: resolveFrom } = createRequire(file);
  return [...readFileSync(file, "utf8").matchAll(REQUIRED_PATH)].map(([, path]) =>
    relative(ROOT, resolveFrom(path)),
  );
}

function scriptsRunWithoutImportBy(file) {
  const source = readFileSync(file, "utf8");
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
      { cwd, env: ISOLATED_GIT_ENV },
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
    env: { ...ISOLATED_GIT_ENV, PATH: `${join(cwd, "bin")}:${process.env.PATH}` },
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
    const loaders = globSync(["tests/**/*.js", "src/mitm/**/*.js"], {
      cwd: ROOT,
      exclude: ["**/node_modules/**"],
    });
    const required = new Set(loaders.flatMap((file) => filesRequiredBy(join(ROOT, file))));

    expect(required).toContain("src/lib/appDir.cjs");
    expect(missingFromTheList(required)).toEqual([]);
  });

  it("runs every fast test for a script that a fast test runs as a process", () => {
    const tests = globSync("tests/**/*.test.js", { cwd: ROOT, exclude: ["**/node_modules/**"] });
    const scripts = new Set(tests.flatMap((file) => scriptsRunWithoutImportBy(join(ROOT, file))));

    expect(scripts).toContain("scripts/build-kotlin.mjs");
    expect(missingFromTheList(scripts)).toEqual(RUN_ONLY_BY_SLOW_TESTS);
  });
});
