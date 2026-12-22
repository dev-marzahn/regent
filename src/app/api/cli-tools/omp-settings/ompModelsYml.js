import { parseYAML } from "confbox";
import { PROVIDER_KEY, PROVIDER_KEYS } from "@/shared/constants/brand.js";
import { ConfigValueError, yamlString } from "../configText.js";

const PROVIDERS_HEADING = /^providers:\s*(\{\s*\})?\s*(#.*)?$/;
const REGENT_HEADING = new RegExp(`^(["']?)(?:${PROVIDER_KEYS.join("|")})\\1\\s*:`);
const PROVIDER_ONLY_FIELD = /^(baseUrl|apiKey|models|modelOverrides):/;
const REGENT_FIELDS_IN_WRITTEN_ORDER = [
  /^baseUrl:/,
  /^apiKey:/,
  /^api: openai-completions$/,
  /^authHeader: true$/,
  /^disableStrictTools: true$/,
  /^discovery: type: proxy$/,
];

const refuse = (reason) =>
  new ConfigValueError("models.yml", `Oh My Pi's models.yml was left as it was: ${reason}`);

const indentOf = (line) => line.length - line.trimStart().length;
const isContent = (line) => /^\s*[^\s#]/.test(line);
const isComment = (line) => /^\s*#/.test(line);
const lineEndingOf = (content) => (content.includes("\r\n") ? "\r\n" : "\n");

function blockEnd(lines, start) {
  const headIndent = indentOf(lines[start]);
  let end = start + 1;
  for (let i = end; i < lines.length; i++) {
    if (lines[i].trim() && indentOf(lines[i]) > headIndent) end = i + 1;
    else if (isContent(lines[i])) break;
  }
  return end;
}

function splitBlocks(lines) {
  const blocks = [];
  for (let start = 0; start < lines.length; start += blocks.at(-1).length) {
    const end = isContent(lines[start]) ? blockEnd(lines, start) : start + 1;
    blocks.push(lines.slice(start, end));
  }
  return blocks;
}

const headOf = (block) => block[0].trim();
const nameOf = (block) => headOf(block).split(":")[0];
const childrenOf = (block) => splitBlocks(block.slice(1));
const withoutComment = (line) => line.replace(/(^|\s)#.*$/, "").trim();
const textOf = (block) => block.map(withoutComment).filter(Boolean).join(" ");
const isRegentField = (block) => REGENT_FIELDS_IN_WRITTEN_ORDER.some((f) => f.test(textOf(block)));
const isProvider = (block) => childrenOf(block).some((c) => PROVIDER_ONLY_FIELD.test(headOf(c)));

function withoutOrphansAtEnd(provider) {
  const blocks = childrenOf(provider);
  const fields = blocks.filter((block) => isContent(block[0]));
  const own = fields.slice(0, -REGENT_FIELDS_IN_WRITTEN_ORDER.length);
  const orphans = fields.slice(own.length);
  const endsInRegentFields = REGENT_FIELDS_IN_WRITTEN_ORDER.every(
    (field, i) => orphans[i] && field.test(textOf(orphans[i])),
  );
  if (own.length === 0 || !endsInRegentFields) return provider;

  const ownNames = new Set(own.map(nameOf));
  if (!orphans.some((orphan) => ownNames.has(nameOf(orphan)))) {
    throw refuse(
      `the fields at the end of "${nameOf(provider)}" may be left over from an earlier disconnect. Remove them by hand if they are, or move them to the top of that provider if they are yours`,
    );
  }
  const kept = blocks.flatMap((block) =>
    orphans.includes(block) ? block.filter(isComment) : block,
  );
  return withoutOrphansAtEnd([provider[0], ...kept]);
}

const userProviders = (blocks) =>
  blocks.flatMap((block) => {
    if (REGENT_HEADING.test(headOf(block))) {
      return userProviders(childrenOf(block).filter(isProvider));
    }
    if (isRegentField(block)) return [];
    return [withoutOrphansAtEnd(block)];
  });

function withoutRegentLines(section) {
  const before = childrenOf(section);
  const after = userProviders(before).flat();
  if (after.length === section.length - 1) return section;
  return after.some(isContent) ? [section[0], ...after] : after;
}

const isMappingOrEmpty = (value) =>
  value == null || (typeof value === "object" && !Array.isArray(value));

function parseModels(content) {
  let config;
  try {
    config = parseYAML(content);
  } catch {
    throw refuse("it is not valid YAML");
  }
  if (!isMappingOrEmpty(config) || !isMappingOrEmpty(config?.providers)) {
    throw refuse("its providers are not a YAML mapping");
  }
  return config;
}

const withoutRegent = (lines) =>
  splitBlocks(lines).flatMap((block) =>
    PROVIDERS_HEADING.test(block[0]) ? withoutRegentLines(block) : block,
  );

function parsesToRegentProvider(content) {
  const providers = parseModels(content)?.providers ?? {};
  return PROVIDER_KEYS.some((key) => key in providers);
}

function answerUnlessRefused(ask, answerWhenRefused) {
  try {
    return ask();
  } catch (error) {
    if (error instanceof ConfigValueError) return answerWhenRefused;
    throw error;
  }
}

export function holdsRegentFields(content) {
  const lines = content.split(/\r?\n/);
  return (
    answerUnlessRefused(() => withoutRegent(lines).length < lines.length, true) ||
    answerUnlessRefused(() => parsesToRegentProvider(content), false)
  );
}

export function removeRegentProvider(content) {
  const cleaned = withoutRegent(content.split(/\r?\n/)).join(lineEndingOf(content));
  if (parsesToRegentProvider(cleaned)) {
    throw refuse("its Regent provider is written in a form that can't be edited safely");
  }
  return cleaned;
}

const regentProviderLines = ({ baseUrl, apiKey }, indent) =>
  [
    `${PROVIDER_KEY}:`,
    `  baseUrl: ${yamlString(baseUrl, "Base URL")}`,
    `  apiKey: ${yamlString(apiKey, "API key")}`,
    "  api: openai-completions",
    "  authHeader: true",
    "  disableStrictTools: true",
    "  discovery:",
    "    type: proxy",
  ].map((line) => " ".repeat(indent) + line);

export function setRegentProvider(content, provider) {
  const cleaned = removeRegentProvider(content);
  const lines = cleaned.split(/\r?\n/);
  if (!lines.some((line) => PROVIDERS_HEADING.test(line))) {
    if (lines.at(-1) === "") lines.pop();
    lines.push("providers:", "");
  }
  const heading = lines.findIndex((line) => PROVIDERS_HEADING.test(line));
  const firstProvider = lines.slice(heading + 1).find(isContent) ?? "";
  lines[heading] = lines[heading].replace(/\{\s*\}/, "").trimEnd();
  lines.splice(heading + 1, 0, ...regentProviderLines(provider, indentOf(firstProvider) || 2));
  const updated = lines.join(lineEndingOf(content));
  parseModels(updated);
  return updated;
}
