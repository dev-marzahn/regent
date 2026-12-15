import { spawnSync } from "node:child_process";
import { readFileSync, statSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, isAbsolute, relative, resolve } from "node:path";
import { pathToFileURL } from "node:url";

const SOURCE_EXT = /\.(?:[cm]?js|jsx|[cm]?ts|tsx)$/;
const EXCLUDED_PATH = /^[^/]+\.config\.|^open-sse\/providers\/registry\/index\.js$/;

const require = createRequire(import.meta.url);
const strykerPackagePath = require.resolve("@stryker-mutator/core/package.json");
const strykerPackage = JSON.parse(readFileSync(strykerPackagePath, "utf8"));
const STRYKER_BIN = resolve(dirname(strykerPackagePath), strykerPackage.bin.stryker);

function normalizeRepoPath(entry, root) {
  const trimmed = entry.trim().replaceAll("\\", "/").replace(/^\.\//, "");
  if (!trimmed) return null;
  const fullPath = resolve(root, trimmed);
  const rel = relative(root, fullPath).replaceAll("\\", "/");
  if (!rel || rel.startsWith("..") || isAbsolute(rel)) return null;
  return { rel, fullPath };
}

function isRegularFile(filePath) {
  try {
    return statSync(filePath).isFile();
  } catch {
    return false;
  }
}

export function selectMutableFiles(raw, root = process.cwd()) {
  if (!raw) return [];
  const seen = new Set();
  const mutable = [];
  for (const entry of raw.split(",")) {
    const normalized = normalizeRepoPath(entry, root);
    if (!normalized || seen.has(normalized.rel)) continue;
    const { rel, fullPath } = normalized;
    if (!SOURCE_EXT.test(rel) || EXCLUDED_PATH.test(rel)) continue;
    if (!isRegularFile(fullPath)) continue;
    seen.add(rel);
    mutable.push(rel);
  }
  return mutable;
}

export function runMutation(env = process.env, root = process.cwd()) {
  const files = selectMutableFiles(env.MUTATION_FILES, root);
  if (files.length === 0) return 0;
  const result = spawnSync(process.execPath, [STRYKER_BIN, "run", "--mutate", files.join(",")], {
    cwd: root,
    stdio: "inherit",
    env,
  });
  if (result.error) throw result.error;
  return result.status ?? 1;
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  process.exit(runMutation());
}
