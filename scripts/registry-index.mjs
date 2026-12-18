import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const REGISTRY_DIR = join(import.meta.dirname, "../open-sse/providers/registry");
const INDEX_FILE = join(REGISTRY_DIR, "index.js");
const HEADER = "// Auto-generated: static imports for all registry entries";
const IMPORT_LINE = /import (p\w+) from "\.\/([^"]+)";/g;
const ARRAY_ITEM = /^\s*(?:\/\/ )?(p\w+),/gm;

export const HIDDEN_PROVIDERS = {
  "trae.js": "trae — hidden, no tool calling",
  "devin-cli.js": "devin-cli — hidden, spawns local agent with shell/fs access",
  "windsurf.js": "windsurf — hidden, no tool calling",
};

function withIds(entries, files) {
  let nextNumber =
    Math.max(-1, ...entries.map(({ id }) => Number(id.slice(1))).filter(Number.isInteger)) + 1;
  return files.map((file) => ({ id: `p${nextNumber++}`, file }));
}

export function buildRegistryIndex(currentIndex, providerFiles, hidden = HIDDEN_PROVIDERS) {
  const imports = [...currentIndex.matchAll(IMPORT_LINE)].map(([, id, file]) => ({ id, file }));
  const fileById = new Map(imports.map(({ id, file }) => [id, file]));
  const arrayOrder = currentIndex.slice(currentIndex.indexOf("export default ["));
  const listed = [...arrayOrder.matchAll(ARRAY_ITEM)]
    .map(([, id]) => ({ id, file: fileById.get(id) }))
    .filter(({ file }) => file);
  const listedFiles = new Set(listed.map(({ file }) => file));
  const present = new Set(providerFiles);
  const kept = listed.filter(({ file }) => present.has(file));
  const added = withIds(imports, providerFiles.filter((file) => !listedFiles.has(file)).sort());
  const keptImports = imports.filter(({ file }) => present.has(file) && listedFiles.has(file));
  const importLines = [...keptImports, ...added].map(
    ({ id, file }) => `${hidden[file] ? "// " : ""}import ${id} from "./${file}";`,
  );
  const items = [...kept, ...added].map(({ id, file }) =>
    hidden[file] ? `  // ${id}, // ${hidden[file]}` : `  ${id},`,
  );
  return [HEADER, ...importLines, "export default [", ...items, "];", ""].join("\n");
}

function providerFiles() {
  return readdirSync(REGISTRY_DIR).filter((file) => file.endsWith(".js") && file !== "index.js");
}

function main(checkOnly) {
  const current = readFileSync(INDEX_FILE, "utf8");
  const generated = buildRegistryIndex(current, providerFiles());
  if (generated === current) {
    console.log("Provider registry index is up to date.");
    return;
  }
  if (checkOnly) {
    console.error("open-sse/providers/registry/index.js is stale: run `bun run registry:index`.");
    process.exitCode = 1;
    return;
  }
  writeFileSync(INDEX_FILE, generated);
  console.log("Provider registry index regenerated.");
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main(process.argv.includes("--check"));
