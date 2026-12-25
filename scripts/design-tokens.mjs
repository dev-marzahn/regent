import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

export const PIN_FILE = "elizabeth-design.json";
export const TOKENS_ASSET = {
  source: "dist/regent.css",
  local: "src/app/elizabeth.css",
};

export const FONT_ASSETS = [
  { source: "fonts/inter/OFL.txt", local: "public/fonts/inter/OFL.txt" },
  {
    source: "fonts/inter/web/Inter-Regular.woff2",
    local: "public/fonts/inter/Inter-Regular.woff2",
  },
  {
    source: "fonts/inter/web/Inter-Medium.woff2",
    local: "public/fonts/inter/Inter-Medium.woff2",
  },
  {
    source: "fonts/inter/web/Inter-SemiBold.woff2",
    local: "public/fonts/inter/Inter-SemiBold.woff2",
  },
  { source: "fonts/literata/OFL.txt", local: "public/fonts/literata/OFL.txt" },
  {
    source: "fonts/literata/web/Literata-Regular.woff2",
    local: "public/fonts/literata/Literata-Regular.woff2",
  },
  {
    source: "fonts/literata/web/Literata-Italic.woff2",
    local: "public/fonts/literata/Literata-Italic.woff2",
  },
  {
    source: "fonts/literata/web/Literata-Bold.woff2",
    local: "public/fonts/literata/Literata-Bold.woff2",
  },
  {
    source: "fonts/literata/web/Literata-BoldItalic.woff2",
    local: "public/fonts/literata/Literata-BoldItalic.woff2",
  },
  { source: "fonts/jetbrains-mono/OFL.txt", local: "public/fonts/jetbrains-mono/OFL.txt" },
  {
    source: "fonts/jetbrains-mono/web/JetBrainsMono-Regular.woff2",
    local: "public/fonts/jetbrains-mono/JetBrainsMono-Regular.woff2",
  },
];

export const ALL_ASSETS = [TOKENS_ASSET, ...FONT_ASSETS];

const DEFAULT_ROOT = resolve(import.meta.dirname, "..");
const RAW_BASE_URL = "https://raw.githubusercontent.com";
const RETRY_PAUSES_MS = [1_000, 2_000, 4_000];
const TRY_LIMIT_MS = 15_000;
const VALID_REF = /^[A-Za-z0-9._/-]+$/;
const VALID_REPO = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;

function assertValidRef(ref) {
  if (
    typeof ref !== "string" ||
    !ref ||
    !VALID_REF.test(ref) ||
    ref.startsWith("/") ||
    ref.endsWith("/") ||
    ref.includes("..")
  ) {
    throw new Error(`Invalid design-system ref: ${JSON.stringify(ref)}`);
  }
}

export function readPin(rootDir = DEFAULT_ROOT) {
  const raw = readFileSync(join(rootDir, PIN_FILE), "utf8");
  const parsed = JSON.parse(raw);
  if (typeof parsed.repo !== "string" || !VALID_REPO.test(parsed.repo)) {
    throw new Error(`Invalid repo in ${PIN_FILE}: ${JSON.stringify(parsed.repo)}`);
  }
  assertValidRef(parsed.ref);
  return { repo: parsed.repo, ref: parsed.ref };
}

function buildRawUrl(repo, ref, sourcePath) {
  const encodedRef = ref.split("/").map(encodeURIComponent).join("/");
  return `${RAW_BASE_URL}/${repo}/${encodedRef}/${sourcePath}`;
}

function describeConnectionError({ message, cause }) {
  return cause ? `${message} (${cause.code ?? cause.message})` : message;
}

async function tryDownload(url, { fetchImpl, tryLimitMs }) {
  try {
    const response = await fetchImpl(url, { signal: AbortSignal.timeout(tryLimitMs) });
    if (response.ok) return { bytes: Buffer.from(await response.arrayBuffer()) };
    return {
      failure: `HTTP ${response.status}`,
      isTransient: response.status === 429 || response.status >= 500,
    };
  } catch (error) {
    return { failure: describeConnectionError(error), isTransient: true };
  }
}

async function downloadAsset(asset, pin, network) {
  const url = buildRawUrl(pin.repo, pin.ref, asset.source);
  let attempt = await tryDownload(url, network);
  for (const pauseMs of RETRY_PAUSES_MS) {
    if (!attempt.isTransient) break;
    await network.pauseImpl(pauseMs);
    attempt = await tryDownload(url, network);
  }
  if (attempt.failure) {
    throw new Error(`Failed to fetch ${asset.source} at ${pin.ref}: ${attempt.failure} (${url})`);
  }
  return attempt.bytes;
}

async function fetchAllAssets(pin, network) {
  const entries = await Promise.all(
    ALL_ASSETS.map(async (asset) => [asset.local, await downloadAsset(asset, pin, network)]),
  );
  return new Map(entries);
}

function parseTokenDeclarations(css) {
  const declarations = [];
  let selector = "<root>";
  let depth = 0;
  for (const rawLine of css.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line) continue;
    const openIndex = line.indexOf("{");
    if (openIndex !== -1 && depth === 0) {
      selector = line.slice(0, openIndex).trim() || "<block>";
      depth += 1;
      continue;
    }
    if (line === "}" || line.startsWith("}")) {
      depth = Math.max(0, depth - 1);
      if (depth === 0) selector = "<root>";
      continue;
    }
    const match = line.match(/^(--[\w-]+)\s*:\s*(.+?);?$/);
    if (match) {
      declarations.push({
        selector,
        name: match[1],
        value: match[2].trim(),
      });
    }
  }
  return declarations;
}

function findFirstCssDiff(expectedCss, actualCss) {
  const expected = parseTokenDeclarations(expectedCss);
  const actual = parseTokenDeclarations(actualCss);
  const len = Math.max(expected.length, actual.length);

  for (let i = 0; i < len; i += 1) {
    const exp = expected[i];
    const act = actual[i];
    if (
      exp &&
      act &&
      exp.selector === act.selector &&
      exp.name === act.name &&
      exp.value === act.value
    ) {
      continue;
    }
    const token = exp ?? act;
    return `token ${token.name} in ${token.selector}`;
  }

  const expectedLines = expectedCss.split(/\r?\n/);
  const actualLines = actualCss.split(/\r?\n/);
  const maxLines = Math.max(expectedLines.length, actualLines.length);
  for (let i = 0; i < maxLines; i += 1) {
    if (expectedLines[i] !== actualLines[i]) {
      return `line ${i + 1} differs`;
    }
  }

  return "content differs";
}

export async function checkDesignAssets({
  rootDir = DEFAULT_ROOT,
  fetchImpl = fetch,
  pauseImpl = sleep,
  tryLimitMs = TRY_LIMIT_MS,
} = {}) {
  const pin = readPin(rootDir);
  const fetched = await fetchAllAssets(pin, { fetchImpl, pauseImpl, tryLimitMs });

  for (const asset of ALL_ASSETS) {
    const localPath = join(rootDir, asset.local);
    if (!existsSync(localPath)) {
      return {
        ok: false,
        ref: pin.ref,
        message: `${asset.local} is missing for pin ${pin.ref}`,
      };
    }
    const actual = readFileSync(localPath);
    const expected = fetched.get(asset.local);
    if (!actual.equals(expected)) {
      const detail =
        asset === TOKENS_ASSET
          ? `: ${findFirstCssDiff(expected.toString("utf8"), actual.toString("utf8"))}`
          : "";
      return {
        ok: false,
        ref: pin.ref,
        message: `${asset.local} differs from pin ${pin.ref}${detail}`,
      };
    }
  }

  return { ok: true, ref: pin.ref };
}

function commitFilesAtomically(entries, renameImpl = renameSync) {
  const stamp = `${process.pid}-${Date.now()}`;
  const staged = entries.map((entry, index) => ({
    targetPath: entry.targetPath,
    content: entry.content,
    stagedPath: `${entry.targetPath}.tmp-${stamp}-${index}`,
    backupPath: `${entry.targetPath}.bak-${stamp}-${index}`,
  }));

  const backups = [];
  const createdTargets = [];

  try {
    for (const item of staged) {
      mkdirSync(dirname(item.targetPath), { recursive: true });
      writeFileSync(item.stagedPath, item.content);
    }

    for (const item of staged) {
      const hadTarget = existsSync(item.targetPath);
      if (hadTarget) {
        renameImpl(item.targetPath, item.backupPath);
        backups.push(item);
      }
      renameImpl(item.stagedPath, item.targetPath);
      if (!hadTarget) {
        createdTargets.push(item.targetPath);
      }
    }
  } catch (error) {
    for (const targetPath of createdTargets.reverse()) {
      try {
        rmSync(targetPath, { force: true });
      } catch {
        continue;
      }
    }
    for (const item of backups.reverse()) {
      try {
        renameSync(item.backupPath, item.targetPath);
      } catch {
        continue;
      }
    }
    for (const item of staged) {
      try {
        rmSync(item.stagedPath, { force: true });
      } catch {
        continue;
      }
    }
    throw error;
  }

  for (const item of backups) {
    rmSync(item.backupPath, { force: true });
  }
}

export async function updateDesignAssets(
  newRef,
  {
    rootDir = DEFAULT_ROOT,
    fetchImpl = fetch,
    pauseImpl = sleep,
    tryLimitMs = TRY_LIMIT_MS,
    renameImpl = renameSync,
  } = {},
) {
  assertValidRef(newRef);
  const currentPin = readPin(rootDir);
  const nextPin = { repo: currentPin.repo, ref: newRef };
  const fetched = await fetchAllAssets(nextPin, { fetchImpl, pauseImpl, tryLimitMs });

  const writes = ALL_ASSETS.map((asset) => ({
    targetPath: join(rootDir, asset.local),
    content: fetched.get(asset.local),
  }));
  writes.push({
    targetPath: join(rootDir, PIN_FILE),
    content: `${JSON.stringify(nextPin, null, 2)}\n`,
  });

  commitFilesAtomically(writes, renameImpl);
  return nextPin;
}

async function runCli(argv) {
  const [command, ref] = argv;
  if (command === "check") {
    const result = await checkDesignAssets();
    if (!result.ok) {
      console.error(`Design drift detected: ${result.message}`);
      console.error("Run `bun run design:update <tag|commit>` to sync from the pinned revision.");
      process.exitCode = 1;
      return;
    }
    console.log(`Design tokens and fonts match pin ${result.ref}.`);
    return;
  }

  if (command === "update") {
    if (!ref) {
      console.error("Usage: node scripts/design-tokens.mjs update <tag|commit>");
      process.exitCode = 2;
      return;
    }
    const pin = await updateDesignAssets(ref);
    console.log(`Updated design tokens and fonts to ${pin.repo}@${pin.ref}.`);
    return;
  }

  console.error("Usage: node scripts/design-tokens.mjs <check|update <tag|commit>>");
  process.exitCode = 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  runCli(process.argv.slice(2)).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
