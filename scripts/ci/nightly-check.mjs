#!/usr/bin/env node
import { execFileSync } from "node:child_process";
import { appendFileSync } from "node:fs";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

const SHA_PATTERN = /^[0-9a-f]{40}$/i;
const NIGHTLY_TAG = "nightly";

function normalizeSha(value) {
  const trimmed = String(value ?? "").trim();
  return SHA_PATTERN.test(trimmed) ? trimmed.toLowerCase() : null;
}

export function parseRemoteTagCommit(lsRemoteOutput) {
  let direct = null;
  let peeled = null;
  const directRef = `refs/tags/${NIGHTLY_TAG}`;
  const peeledRef = `refs/tags/${NIGHTLY_TAG}^{}`;

  for (const line of String(lsRemoteOutput ?? "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed) continue;
    const [sha, ref] = trimmed.split(/\s+/);
    const normalized = normalizeSha(sha);
    if (!normalized) continue;
    if (ref === peeledRef) peeled = normalized;
    else if (ref === directRef) direct = normalized;
  }

  return peeled ?? direct;
}

export function decideNightlyRun({ headCommit, nightlyCommit = null }) {
  const head = normalizeSha(headCommit);
  if (!head) {
    throw new Error(`Invalid head commit SHA: ${String(headCommit ?? "")}`);
  }
  const nightly = nightlyCommit ? normalizeSha(nightlyCommit) : null;
  const shortHead = head.slice(0, 8);

  if (!nightly) {
    return {
      shouldRun: true,
      commit: head,
      summary: `Nightly running: no existing nightly tag; testing master at ${shortHead}.`,
    };
  }

  if (head === nightly) {
    return {
      shouldRun: false,
      commit: head,
      summary: `Nightly skipped: master is still at ${shortHead} (matches nightly tag).`,
    };
  }

  return {
    shouldRun: true,
    commit: head,
    summary: `Nightly running: master moved from ${nightly.slice(0, 8)} to ${shortHead}.`,
  };
}

function readHeadCommit() {
  return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
}

function readRemoteTagCommit() {
  const output = execFileSync(
    "git",
    ["ls-remote", "--tags", "origin", `refs/tags/${NIGHTLY_TAG}`, `refs/tags/${NIGHTLY_TAG}^{}`],
    { encoding: "utf8" },
  );
  return parseRemoteTagCommit(output);
}

function main(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      head: { type: "string" },
      nightly: { type: "string" },
    },
  });

  const headCommit = values.head ?? readHeadCommit();
  const nightlyCommit = values.nightly !== undefined ? values.nightly : readRemoteTagCommit();
  const decision = decideNightlyRun({ headCommit, nightlyCommit });

  if (process.env.GITHUB_OUTPUT) {
    appendFileSync(
      process.env.GITHUB_OUTPUT,
      `should_run=${decision.shouldRun}\ncommit=${decision.commit}\n`,
    );
  }
  if (process.env.GITHUB_STEP_SUMMARY && !decision.shouldRun) {
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, `${decision.summary}\n`);
  }
  console.log(decision.summary);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2));
}
