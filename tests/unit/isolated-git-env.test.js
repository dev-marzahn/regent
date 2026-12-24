import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { afterEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";
import { sourceFiles } from "./helpers/sourceFiles.js";

const git = (cwd, ...args) =>
  execFileSync("git", args, { cwd, encoding: "utf8", stdio: "pipe" }).trim();

const createsRepo = (source) =>
  /\bcreateScratchRepo\(/.test(source) ||
  /\bgit init\b/.test(source) ||
  (/["'`]git["'`]/.test(source) && /["'`]init["'`]/.test(source));

function stubEnvOfHookIn(bystander) {
  vi.stubEnv("GIT_DIR", join(bystander, ".git"));
  vi.stubEnv("GIT_WORK_TREE", bystander);
  vi.stubEnv("GIT_INDEX_FILE", join(bystander, ".git/index"));
}

function stubHomeWithFailingCommitHook(home) {
  const hooks = join(home, "hooks");
  mkdirSync(hooks);
  writeFileSync(join(hooks, "commit-msg"), "#!/bin/sh\nexit 1\n", { mode: 0o755 });
  writeFileSync(join(home, ".gitconfig"), `[core]\n\thooksPath = ${hooks}\n`);
  vi.stubEnv("HOME", home);
}

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("the isolated git environment", () => {
  it("keeps a commit in its temporary repo when git runs the tests from a hook", () => {
    const dir = mkdtempSync(join(tmpdir(), "isolated-git-env-"));
    onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
    const bystander = join(dir, "bystander");
    const repo = join(dir, "repo");
    mkdirSync(bystander);
    mkdirSync(repo);
    stubEnvOfHookIn(bystander);
    stubHomeWithFailingCommitHook(dir);
    git(bystander, "init", "-q");

    isolateGitEnv();
    git(repo, "init", "-q");
    writeFileSync(join(repo, "file.txt"), "");
    git(repo, "add", "file.txt");
    git(repo, "-c", "user.name=test", "-c", "user.email=test@example.org", "commit", "-qm", "only");

    expect(git(repo, "log", "--format=%s")).toBe("only");
    expect(git(bystander, "for-each-ref")).toBe("");
    expect(existsSync(join(bystander, ".git/index"))).toBe(false);
  });

  it.each([
    ["the scratch repo helper", "const { cwd } = createScratchRepo();"],
    ["a shell command", "execSync(`git init -q ${cwd}`);"],
    ["an argument list", 'execFileSync("git", ["init", "-q"], { cwd });'],
  ])("is required of a test that creates a repo through %s", (_form, source) => {
    expect(createsRepo(source)).toBe(true);
  });

  it("is set up by every test file that creates a repo", () => {
    const otherTests = sourceFiles(import.meta.glob("../**/*.test.js", { query: "?raw" }));
    const repoCreators = otherTests.filter(({ source }) => createsRepo(source));
    const notIsolated = repoCreators.filter(({ source }) => !/^isolateGitEnv\(\);$/m.test(source));

    expect(repoCreators.map(({ file }) => basename(file))).toContain("check-changed.test.js");
    expect(notIsolated.map(({ file }) => file)).toEqual([]);
  });
});
