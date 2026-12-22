import { parseTOML } from "confbox";

export const STRING_LITERAL = String.raw`(?:"(?:[^"\\\r\n]|\\.)*"|'[^'\r\n]*')`;
const MULTILINE_STRING = String.raw`"""(?:[^\\]|\\[^])*?"{3,5}|'''[^]*?'{3,5}`;
const KEY = String.raw`(?:[\w-]+|${STRING_LITERAL})`;
const KEY_PATH = String.raw`[ \t]*${KEY}[ \t]*(?:\.[ \t]*${KEY}[ \t]*)*`;
const HEADER = String.raw`^[ \t]*(?:\[${KEY_PATH}\]|\[\[${KEY_PATH}\]\])`;
const TOKENS = new RegExp(
  String.raw`(?<header>${HEADER})|${MULTILINE_STRING}|${STRING_LITERAL}|#[^\r\n]*|(?<open>[[{])|(?<close>[\]}])`,
  "gm",
);
const NEVER_AN_ARRAY = /^[ \t]*\[\[?[ \t]*(?!(?:true|false|inf|nan)\b)[A-Za-z_]/;

const BLANK_OR_COMMENT_LINES = String.raw`(?:[ \t]*(?:#[^\r\n]*)?\r?\n)*`;
const CONTENT_LINE = String.raw`(?![ \t]*(?:#|\r?$))[^\r\n]+(?:\r?\n)?`;
const UP_TO_LAST_CONTENT_LINE = new RegExp(`^(?:${BLANK_OR_COMMENT_LINES}${CONTENT_LINE})*`, "m");
const BLANK_LINE_AT_END = /(?<=^|\n)[ \t]*\r?\n$/;

export const readTomlString = (literal) => parseTOML(`value = ${literal}`).value;
export const withFinalNewline = (toml) => (!toml || toml.endsWith("\n") ? toml : `${toml}\n`);

const readPath = (header) =>
  header.match(new RegExp(KEY, "g")).map((key) => (/^["']/.test(key) ? readTomlString(key) : key));

function findHeaders(toml) {
  const headers = [];
  let depth = 0;
  for (const { 0: token, index, groups } of toml.matchAll(TOKENS)) {
    if (groups.open) depth += 1;
    else if (groups.close) depth = Math.max(0, depth - 1);
    else if (groups.header && (depth === 0 || NEVER_AN_ARRAY.test(token))) {
      headers.push({ path: readPath(token), start: index, headerEnd: index + token.length });
      depth = 0;
    }
  }
  return headers;
}

function listTables(toml) {
  return findHeaders(toml).map((header, position, headers) => {
    const nextStart = headers[position + 1]?.start ?? toml.length;
    const bodyStart = toml.indexOf("\n", header.headerEnd) + 1 || toml.length;
    const [body] = toml.slice(bodyStart, nextStart).match(UP_TO_LAST_CONTENT_LINE);
    return { ...header, bodyStart, body, end: bodyStart + body.length };
  });
}

const isWithin = (path, parent) => parent.every((key, position) => path[position] === key);

export const findTable = (toml, path) =>
  listTables(toml).find((table) => table.path.length === path.length && isWithin(table.path, path));

export const replaceTableBody = (toml, { bodyStart, end }, body) =>
  toml.slice(0, bodyStart) + body + toml.slice(end);

export const removeTable = (toml, { start, end }) =>
  toml.slice(0, start).replace(BLANK_LINE_AT_END, "") + toml.slice(end);

export const removeTableTree = (toml, path) =>
  listTables(toml)
    .filter((table) => isWithin(table.path, path))
    .reduceRight(removeTable, toml);
