#!/usr/bin/env node
import { spawnSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { normalizeSha } from "./sha.mjs";

const REPO_PATTERN = /^[A-Za-z0-9_-][A-Za-z0-9_.-]*\/[A-Za-z0-9_-][A-Za-z0-9_.-]*$/;
const NIGHTLY_WORKFLOW = "nightly.yml";
const MASTER_REF = "origin/master";
const SUPPORT_REF_PATTERN = "refs/remotes/origin/support/v*";
const GITHUB_API_BASE = "https://api.github.com";

export function isCommitAncestor(commit, ref, { cwd = process.cwd() } = {}) {
  const result = spawnSync("git", ["merge-base", "--is-ancestor", commit, ref], {
    cwd,
    encoding: "utf8",
  });

  if (result.error) {
    throw new Error(`Failed to check whether ${commit} is on ${ref}: ${result.error.message}`);
  }
  if (result.status === 0) return true;
  if (result.status === 1) return false;

  throw new Error(
    `git merge-base --is-ancestor failed (exit ${result.status}) for ${commit} against ${ref}.`,
  );
}

function listMatchingRefs(pattern, { cwd = process.cwd() } = {}) {
  const result = spawnSync("git", ["for-each-ref", "--format=%(refname)", pattern], {
    cwd,
    encoding: "utf8",
  });

  if (result.error) {
    throw new Error(`Failed to list refs matching ${pattern}: ${result.error.message}`);
  }
  if (result.status !== 0) {
    throw new Error(`git for-each-ref failed (exit ${result.status}) for ${pattern}.`);
  }

  return result.stdout
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter(Boolean);
}

export function classifyReleaseCommit(
  commit,
  { masterRef = MASTER_REF, supportRefPattern = SUPPORT_REF_PATTERN, cwd = process.cwd() } = {},
) {
  if (isCommitAncestor(commit, masterRef, { cwd })) {
    return "master";
  }

  const supportRefs = listMatchingRefs(supportRefPattern, { cwd });
  for (const ref of supportRefs) {
    if (isCommitAncestor(commit, ref, { cwd })) {
      return "support";
    }
  }

  return "other";
}

export function evaluateNightlyGate({ commit, runs }) {
  const greenRun = Array.isArray(runs) ? runs.find((run) => run?.conclusion === "success") : null;

  if (greenRun) {
    const runUrl = typeof greenRun.html_url === "string" ? greenRun.html_url : null;
    return {
      ok: true,
      skipped: false,
      commit,
      runId: greenRun.id ?? null,
      runUrl,
      message: `Green ${NIGHTLY_WORKFLOW} run verified for ${commit.slice(0, 8)}${runUrl ? ` (${runUrl})` : ""}.`,
    };
  }

  return {
    ok: false,
    skipped: false,
    commit,
    runId: null,
    runUrl: null,
    message: `No successful ${NIGHTLY_WORKFLOW} run found for commit ${commit}. Wait for the nightly workflow to pass on this commit or dispatch it by hand (gh workflow run ${NIGHTLY_WORKFLOW} --ref master) before tagging a release.`,
  };
}

export async function checkNightlyGate({
  commit,
  repository,
  token = "",
  masterRef = MASTER_REF,
  supportRefPattern = SUPPORT_REF_PATTERN,
  cwd = process.cwd(),
  classifyCommit,
  fetchImpl = fetch,
}) {
  const normalized = normalizeSha(commit);
  if (!normalized) {
    throw new Error(`Invalid commit SHA: ${String(commit ?? "")}`);
  }
  const repo = String(repository ?? "").trim();
  if (!REPO_PATTERN.test(repo) || repo.includes("..")) {
    throw new Error(`Invalid repository: ${repo || "<empty>"}`);
  }

  const branchKind = classifyCommit
    ? classifyCommit(normalized)
    : classifyReleaseCommit(normalized, { masterRef, supportRefPattern, cwd });

  if (branchKind === "support") {
    return {
      ok: true,
      skipped: true,
      commit: normalized,
      runId: null,
      runUrl: null,
      message: `Skipped ${NIGHTLY_WORKFLOW} gate for ${normalized.slice(0, 8)} (commit is on a support/v* branch).`,
    };
  }

  if (branchKind !== "master") {
    return {
      ok: false,
      skipped: false,
      commit: normalized,
      runId: null,
      runUrl: null,
      message: `Refused release for commit ${normalized}: commit is neither on ${masterRef} nor on an origin/support/v* branch.`,
    };
  }

  const url = `${GITHUB_API_BASE}/repos/${repo}/actions/workflows/${NIGHTLY_WORKFLOW}/runs?head_sha=${normalized}&status=completed&per_page=100`;
  const headers = {
    Accept: "application/vnd.github+json",
    "User-Agent": "regent-release-gate",
    "X-GitHub-Api-Version": "2022-11-28",
  };
  if (token) {
    headers.Authorization = `Bearer ${token}`;
  }

  const response = await fetchImpl(url, { headers });
  if (!response.ok) {
    throw new Error(
      `GitHub Actions API returned HTTP ${response.status} while checking ${NIGHTLY_WORKFLOW} runs for ${normalized}.`,
    );
  }

  const payload = await response.json();
  if (!Array.isArray(payload?.workflow_runs)) {
    throw new Error("GitHub Actions API response did not contain workflow_runs.");
  }

  return evaluateNightlyGate({
    commit: normalized,
    runs: payload.workflow_runs,
  });
}

async function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      commit: { type: "string" },
      repo: { type: "string" },
    },
  });

  if (!values.commit || !values.repo) {
    throw new Error("Usage: release-nightly-gate.mjs --commit <sha> --repo <owner/name>");
  }

  const result = await checkNightlyGate({
    commit: values.commit,
    repository: values.repo,
    token: process.env.GITHUB_TOKEN ?? "",
  });

  if (!result.ok) {
    console.error(`::error title=Nightly gate failed::${result.message}`);
    process.exit(1);
  }

  if (process.env.GITHUB_STEP_SUMMARY) {
    const summaryLine = result.skipped
      ? `- Nightly gate: skipped for \`${result.commit}\` (support branch).\n`
      : `- Nightly gate: verified green \`${NIGHTLY_WORKFLOW}\` run for \`${result.commit}\`${result.runUrl ? ` ([run](${result.runUrl}))` : ""}.\n`;
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, summaryLine);
  }
  console.log(result.message);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2)).catch((error) => {
    console.error(`::error title=Nightly gate failed::${error.message}`);
    process.exit(1);
  });
}
