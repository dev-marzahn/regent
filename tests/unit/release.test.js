import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { nextSteps, release, releaseErrors } from "../../scripts/release.mjs";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";

isolateGitEnv();

const scripts = path.join(import.meta.dirname, "../../scripts");

const FAKE_CLIFF = `
const fs = require("node:fs");
fs.appendFileSync(require("node:path").join(__dirname, "cliff-args.log"), process.argv.slice(2).join(" ") + "\\n");
const tag = process.argv[process.argv.indexOf("--tag") + 1];
const old = fs.existsSync("CHANGELOG.md") ? fs.readFileSync("CHANGELOG.md", "utf8") : "";
fs.writeFileSync("CHANGELOG.md", "# " + tag + " (2026-01-01)\\n\\n## Fixes\\n- fake entry\\n\\n" + old);
`;

let dir;
let repo;

const git = (...args) =>
  execFileSync("git", args, {
    cwd: repo,
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trim();

const write = (file, content) => {
  fs.mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
  fs.writeFileSync(path.join(repo, file), content);
};

const commit = (subject, files) => {
  for (const [file, content] of Object.entries(files)) write(file, content);
  git("add", "-A");
  git("commit", "-q", "-m", subject);
  return git("rev-parse", "HEAD");
};

const version = () => JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8")).version;

function buildRepo() {
  git("init", "-q", "-b", "master");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");
  git("config", "tag.gpgsign", "false");
  commit("feat: initial", {
    "package.json": '{\n  "version": "100.0.0"\n}\n',
    "cli/package.json": '{\n  "version": "100.0.0"\n}\n',
    "CHANGELOG.md": "# v100.0.0 (2026-01-01)\n\n- initial\n",
  });
  git("tag", "-a", "v100.0.0", "-m", "v100.0.0");
  commit("chore(release): v101.0.0", {
    "package.json": '{\n  "version": "101.0.0"\n}\n',
    "cli/package.json": '{\n  "version": "101.0.0"\n}\n',
  });
  git("tag", "-a", "v101.0.0", "-m", "v101.0.0");
  commit("fix(a): latest fix", { "a.txt": "a\n" });
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-script-"));
  repo = path.join(dir, "repo");
  fs.mkdirSync(repo);
  fs.writeFileSync(path.join(dir, "cliff.cjs"), FAKE_CLIFF);
  vi.stubEnv("RELEASE_GIT_CLIFF", path.join(dir, "cliff.cjs"));
  vi.spyOn(console, "log").mockImplementation(() => {});
  buildRepo();
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(dir, { recursive: true, force: true });
});

describe("release.mjs", { tags: ["feature/release"] }, () => {
  it("bumps root and cli versions, prepends changelog, commits, and tags on master", () => {
    expect(release("101.1.0", { cwd: repo })).toBe("v101.1.0");
    expect(version()).toBe("101.1.0");
    expect(JSON.parse(fs.readFileSync(path.join(repo, "cli/package.json"), "utf8")).version).toBe(
      "101.1.0",
    );
    expect(git("log", "-1", "--format=%s")).toBe("chore(release): v101.1.0");
    expect(git("tag", "-l", "v101.1.0")).toBe("v101.1.0");
    expect(fs.readFileSync(path.join(repo, "CHANGELOG.md"), "utf8")).toMatch(/^# v101\.1\.0/);
    const args = fs.readFileSync(path.join(dir, "cliff-args.log"), "utf8").trim();
    expect(args).toBe("v101.0.0..HEAD --tag v101.1.0 --prepend CHANGELOG.md");
  });

  it("refuses any branch other than master, including support/v*", () => {
    expect(releaseErrors({ version: "100.0.1", branch: "support/v100" })).toEqual([
      "Release from master, not support/v100",
    ]);
    expect(releaseErrors({ version: "101.1.0", branch: "feature/x" })).toEqual([
      "Release from master, not feature/x",
    ]);

    git("checkout", "-q", "-b", "support/v100", "v100.0.0");
    expect(() => release("100.0.1", { cwd: repo })).toThrow(
      /Release from master, not support\/v100/,
    );
  });

  it("refuses a dirty tree, invalid version, and an existing tag", () => {
    expect(releaseErrors({ version: "nope", branch: "master" })).toEqual([
      '"nope" is not a x.y.z version',
    ]);
    expect(() => release("101.0.0", { cwd: repo })).toThrow(/already exists/);
    write("dirty.txt", "x");
    expect(() => release("101.1.0", { cwd: repo })).toThrow(/not clean/);
  });

  it("CLI exits non-zero with a clear message off master", () => {
    git("checkout", "-q", "-b", "feature/x");
    let result;
    try {
      execFileSync(process.execPath, [path.join(scripts, "release.mjs"), "101.1.0"], {
        cwd: repo,
        stdio: ["ignore", "pipe", "pipe"],
      });
    } catch (error) {
      result = error;
    }
    expect(result.status).toBe(1);
    expect(String(result.stderr)).toMatch(/Release from master, not feature\/x/);
  });

  it("prints merge, green nightly, fetch, and tag order for master releases", () => {
    const out = nextSteps("v102.11.0");
    expect(out).not.toContain("or push the release commit");
    expect(out).not.toContain("git tag -f");
    expect(out).toContain("git fetch origin");
    expect(out).toContain("origin/master:package.json");
    expect(out.indexOf("Merge the release PR into master")).toBeLessThan(
      out.indexOf("green nightly"),
    );
    expect(out.indexOf("gh workflow run nightly.yml --ref master")).toBeLessThan(
      out.indexOf("git fetch origin"),
    );
    expect(out.indexOf("git fetch origin")).toBeLessThan(
      out.indexOf("git tag -a v102.11.0 -m v102.11.0 origin/master"),
    );
  });
});
