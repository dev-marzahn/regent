import { execFileSync } from "node:child_process";
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { onTestFinished } from "vite-plus/test";

export function createScratchRepo() {
  const cwd = mkdtempSync(join(tmpdir(), "scratch-repo-"));
  onTestFinished(() => rmSync(cwd, { recursive: true, force: true }));
  const git = (...args) =>
    execFileSync("git", ["-c", "user.name=test", "-c", "user.email=test@example.org", ...args], {
      cwd,
    });
  const write = (path, body) => {
    mkdirSync(dirname(join(cwd, path)), { recursive: true });
    writeFileSync(join(cwd, path), body);
  };
  const executable = (path, body) => {
    write(path, `#!/bin/sh\n${body}\n`);
    chmodSync(join(cwd, path), 0o755);
  };
  const commitAll = (message) => {
    git("add", "--all");
    git("commit", "-qm", message);
  };

  git("init", "-q");
  return { cwd, git, write, executable, commitAll };
}
