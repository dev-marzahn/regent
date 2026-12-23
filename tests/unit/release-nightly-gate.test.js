import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import {
  checkNightlyGate,
  evaluateNightlyGate,
  isCommitAncestor,
} from "../../scripts/ci/release-nightly-gate.mjs";
import { isolateGitEnv } from "./helpers/isolatedGitEnv.js";

isolateGitEnv();

const COMMIT = "a1b2c3d4e5f60718293a4b5c6d7e8f9012345678";

function makeJsonResponse(body, { ok = true, status = 200 } = {}) {
  return {
    ok,
    status,
    json: async () => body,
  };
}

const tempDirs = [];

function createGitFixture() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "release-nightly-gate-"));
  tempDirs.push(dir);
  const git = (...args) =>
    execFileSync("git", args, {
      cwd: dir,
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }).trim();

  git("init", "-q", "-b", "master");
  git("config", "user.email", "test@example.com");
  git("config", "user.name", "Test");
  git("config", "commit.gpgsign", "false");

  fs.writeFileSync(path.join(dir, "file.txt"), "v1\n");
  git("add", "-A");
  git("commit", "-q", "-m", "initial");
  const baseCommit = git("rev-parse", "HEAD");

  fs.writeFileSync(path.join(dir, "file.txt"), "v2\n");
  git("add", "-A");
  git("commit", "-q", "-m", "master commit");
  const masterCommit = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/master", masterCommit);

  git("checkout", "-q", "-b", "support/v100", baseCommit);
  fs.writeFileSync(path.join(dir, "support.txt"), "backport\n");
  git("add", "-A");
  git("commit", "-q", "-m", "backport commit");
  const supportCommit = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/support/v100", supportCommit);

  git("checkout", "-q", "-b", "feature/unmerged", baseCommit);
  fs.writeFileSync(path.join(dir, "feature.txt"), "feature\n");
  git("add", "-A");
  git("commit", "-q", "-m", "unmerged feature commit");
  const featureCommit = git("rev-parse", "HEAD");
  git("update-ref", "refs/remotes/origin/feature/unmerged", featureCommit);

  return { dir, masterCommit, supportCommit, featureCommit };
}

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop(), { recursive: true, force: true });
  }
});

describe("release-nightly-gate", () => {
  it("allows a release when the commit has a completed successful nightly run", () => {
    const result = evaluateNightlyGate({
      commit: COMMIT,
      runs: [
        { id: 10, conclusion: "failure" },
        {
          id: 11,
          conclusion: "success",
          html_url: "https://github.com/dev-marzahn/regent/actions/runs/11",
        },
      ],
    });

    expect(result).toEqual({
      ok: true,
      commit: COMMIT,
      runId: 11,
      runUrl: "https://github.com/dev-marzahn/regent/actions/runs/11",
      message: `Green nightly.yml run verified for a1b2c3d4 (https://github.com/dev-marzahn/regent/actions/runs/11).`,
    });
  });

  it("refuses a release when the commit has no successful nightly run and explains how to proceed", () => {
    const result = evaluateNightlyGate({
      commit: COMMIT,
      runs: [
        { id: 12, conclusion: "failure" },
        { id: 13, conclusion: "cancelled" },
      ],
    });

    expect(result.ok).toBe(false);
    expect(result.runId).toBeNull();
    expect(result.message).toMatch(/dispatch/i);
  });

  it("gates master commits and refuses off-master commits including support/v* branches", async () => {
    const { dir, masterCommit, supportCommit, featureCommit } = createGitFixture();
    expect(isCommitAncestor(masterCommit, "origin/master", { cwd: dir })).toBe(true);
    expect(isCommitAncestor(supportCommit, "origin/master", { cwd: dir })).toBe(false);
    expect(isCommitAncestor(featureCommit, "origin/master", { cwd: dir })).toBe(false);

    const fetchImpl = vi.fn().mockResolvedValue(makeJsonResponse({ workflow_runs: [] }));

    const supportResult = await checkNightlyGate({
      commit: supportCommit,
      repository: "dev-marzahn/regent",
      cwd: dir,
      fetchImpl,
    });
    expect(supportResult.ok).toBe(false);
    expect(supportResult.message).toContain("not on origin/master");
    expect(fetchImpl).not.toHaveBeenCalled();

    const featureResult = await checkNightlyGate({
      commit: featureCommit,
      repository: "dev-marzahn/regent",
      cwd: dir,
      fetchImpl,
    });
    expect(featureResult.ok).toBe(false);
    expect(featureResult.message).toContain("not on origin/master");
    expect(fetchImpl).not.toHaveBeenCalled();

    const masterResult = await checkNightlyGate({
      commit: masterCommit,
      repository: "dev-marzahn/regent",
      cwd: dir,
      fetchImpl,
    });
    expect(masterResult.ok).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it("fails closed when origin/master is missing while checking ancestry", () => {
    const { dir, masterCommit } = createGitFixture();
    expect(() => isCommitAncestor(masterCommit, "origin/does-not-exist", { cwd: dir })).toThrow(
      /merge-base/,
    );
  });

  it("queries the GitHub Actions API by head_sha and does not leak the token in output", async () => {
    const token = "ghs_secret_token";
    const fetchImpl = vi.fn().mockResolvedValue(
      makeJsonResponse({
        workflow_runs: [
          {
            id: 42,
            conclusion: "success",
            html_url: "https://github.com/dev-marzahn/regent/actions/runs/42",
          },
        ],
      }),
    );

    const result = await checkNightlyGate({
      commit: COMMIT.toUpperCase(),
      repository: "dev-marzahn/regent",
      token,
      isOnMaster: () => true,
      fetchImpl,
    });

    expect(result.ok).toBe(true);
    expect(result.runId).toBe(42);
    expect(result.message).not.toContain(token);
    expect(fetchImpl).toHaveBeenCalledWith(
      `https://api.github.com/repos/dev-marzahn/regent/actions/workflows/nightly.yml/runs?head_sha=${COMMIT}&status=completed&per_page=100`,
      expect.any(Object),
    );
  });

  it("fails closed when the Actions API returns an error or malformed payload, without exposing the token", async () => {
    const token = "ghs_super_secret_token";
    const errorFetch = vi.fn().mockResolvedValue(makeJsonResponse({}, { ok: false, status: 503 }));

    await expect(
      checkNightlyGate({
        commit: COMMIT,
        repository: "dev-marzahn/regent",
        token,
        isOnMaster: () => true,
        fetchImpl: errorFetch,
      }),
    ).rejects.toThrow(expect.not.stringContaining(token));

    await expect(
      checkNightlyGate({
        commit: COMMIT,
        repository: "dev-marzahn/regent",
        token,
        isOnMaster: () => true,
        fetchImpl: errorFetch,
      }),
    ).rejects.toThrow(/HTTP 503/);

    const malformedFetch = vi.fn().mockResolvedValue(makeJsonResponse({}));
    await expect(
      checkNightlyGate({
        commit: COMMIT,
        repository: "dev-marzahn/regent",
        isOnMaster: () => true,
        fetchImpl: malformedFetch,
      }),
    ).rejects.toThrow(/workflow_runs/);
  });

  it("rejects invalid commit or repository inputs before making a network call", async () => {
    const fetchImpl = vi.fn();

    await expect(
      checkNightlyGate({
        commit: "not-a-sha",
        repository: "dev-marzahn/regent",
        isOnMaster: () => true,
        fetchImpl,
      }),
    ).rejects.toThrow(/Invalid commit SHA/);
    await expect(
      checkNightlyGate({
        commit: COMMIT,
        repository: "../evil",
        isOnMaster: () => true,
        fetchImpl,
      }),
    ).rejects.toThrow(/Invalid repository/);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
