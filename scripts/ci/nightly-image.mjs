#!/usr/bin/env node
import { readFileSync } from "node:fs";
import { pathToFileURL } from "node:url";

const SHA_PATTERN = /^[0-9a-f]{40}$/i;
const REVISION_LABEL = "org.opencontainers.image.revision";

function revisionFromConfig(entry) {
  const revision = entry?.config?.Labels?.[REVISION_LABEL];
  return typeof revision === "string" ? revision.trim().toLowerCase() : null;
}

export function extractImageRevisions(imageInfo) {
  if (!imageInfo || typeof imageInfo !== "object" || Array.isArray(imageInfo)) return [];

  if ("config" in imageInfo) {
    return [revisionFromConfig(imageInfo)];
  }

  const entries = Object.values(imageInfo);
  if (entries.length === 0) return [];
  if (!entries.every((entry) => entry && typeof entry === "object" && "config" in entry)) {
    return [];
  }
  return entries.map(revisionFromConfig);
}

export function matchesImageRevision(rawJson, expectedCommit) {
  const expected = String(expectedCommit ?? "")
    .trim()
    .toLowerCase();
  if (!SHA_PATTERN.test(expected)) return false;

  let parsed;
  try {
    parsed = typeof rawJson === "string" ? JSON.parse(rawJson) : rawJson;
  } catch {
    return false;
  }

  const revisions = extractImageRevisions(parsed);
  return revisions.length > 0 && revisions.every((rev) => rev === expected);
}

function main([expectedCommit, filePath]) {
  if (!expectedCommit) {
    console.error("usage: nightly-image.mjs <expected-commit> [json-file]");
    process.exit(2);
  }
  const raw = filePath ? readFileSync(filePath, "utf8") : readFileSync(0, "utf8");
  process.exit(matchesImageRevision(raw, expectedCommit) ? 0 : 1);
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  main(process.argv.slice(2));
}
