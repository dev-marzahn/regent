import fs from "fs/promises";
import { parseJSONC, parseTOML, parseYAML } from "confbox";

export class UnreadableConfigError extends Error {
  constructor(file) {
    super(`${file} couldn't be read, so it was left as it was. Fix the file and try again.`);
    this.name = "UnreadableConfigError";
    this.status = 409;
  }
}

function parseJsonWithTrailingCommas(content) {
  const errors = [];
  const config = parseJSONC(content, { errors, allowTrailingComma: true, disallowComments: true });
  if (errors.length > 0) throw new SyntaxError("Invalid JSON");
  return config;
}

const PARSERS = {
  json: parseJsonWithTrailingCommas,
  toml: parseTOML,
  yaml: (content) => parseYAML(content) ?? {},
  yamlWithRepeatedKeys: (content) => parseYAML(content, { json: true }) ?? {},
};

export const isObject = (value) =>
  value !== null && typeof value === "object" && !Array.isArray(value);
const utf8 = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true });

export async function readTextWithByteOrderMark(file) {
  try {
    return utf8.decode(await fs.readFile(file));
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw new UnreadableConfigError(file);
  }
}

export async function readConfigText(file) {
  const text = await readTextWithByteOrderMark(file);
  return text?.replace(/^\uFEFF/, "") ?? null;
}

export function parseConfigText(file, content, format) {
  if (!content.trim()) return {};
  let config;
  try {
    config = PARSERS[format](content);
  } catch {
    throw new UnreadableConfigError(file);
  }
  if (!isObject(config)) throw new UnreadableConfigError(file);
  return config;
}

export async function readExistingConfig(file, format) {
  const text = await readConfigText(file);
  const content = text ?? "";
  return { exists: text !== null, content, config: parseConfigText(file, content, format) };
}

export async function readConfigForStatus(file, format) {
  try {
    return await readExistingConfig(file, format);
  } catch (error) {
    if (error instanceof UnreadableConfigError) return { exists: true, content: "", config: {} };
    throw error;
  }
}
