import { ConfigValueError } from "../configText.js";

const INDENT_STEP = 2;
const ENTRY =
  /^ *(["']?)(?<key>[\w-]+)\1 *:(?:[ \t]+(?<value>"(?:[^"\\]|\\.)*"|'(?:[^']|'')*'|[^#\s].*?))?(?:[ \t]+(?<comment>#.*?))?\s*$/;
const FILLED_FLOW_MAPPING = /^\{(?!\s*\}$)/;
const ALIAS = /^\*/;

const BYTE_ORDER_MARK = "\uFEFF";

const splitLines = (yaml) => yaml.split(/(?<=\n|^\uFEFF)/).filter(Boolean);
const lineEndOf = (line) => line.match(/\r?\n$/)?.[0] ?? "";
const fileLineEndOf = (lines) => lines.map(lineEndOf).find(Boolean) ?? "\n";
const isLineOpen = (line) => line !== BYTE_ORDER_MARK && !line.endsWith("\n");
const indentOf = (line) => line.search(/\S/);
const isContent = (line) => /^\s*[^\s#]/.test(line);
const documentOf = (lines) => ({ indent: -INDENT_STEP, at: -1, end: lines.length });

const childIndentOf = (lines, parent) => {
  const firstChild = lines.slice(parent.at + 1, parent.end).find(isContent);
  return firstChild ? indentOf(firstChild) : parent.indent + INDENT_STEP;
};

const endOfEntry = (lines, at) => {
  const indent = indentOf(lines[at]);
  const next = lines.findIndex(
    (line, index) => index > at && isContent(line) && indentOf(line) <= indent,
  );
  const nested = lines.slice(at + 1, next === -1 ? lines.length : next);
  return at + 2 + nested.findLastIndex((line) => indentOf(line) > indent);
};

const childrenOf = (lines, parent) => {
  const indent = childIndentOf(lines, parent);
  return lines.slice(parent.at + 1, parent.end).flatMap((line, offset) => {
    const entry = indentOf(line) === indent && line.match(ENTRY)?.groups;
    const at = parent.at + 1 + offset;
    return entry ? [{ ...entry, indent, at, end: endOfEntry(lines, at) }] : [];
  });
};

const findEntry = (lines, path) =>
  path.reduce(
    (parent, key) => parent && childrenOf(lines, parent).findLast((entry) => entry.key === key),
    documentOf(lines),
  );

const scalarOf = (value) => value?.replace(/^(["'])(.*)\1$/, "$2") || undefined;

const readMapping = (lines, entries) =>
  Object.fromEntries(
    entries.map((entry) => {
      const children = childrenOf(lines, entry);
      return [
        entry.key,
        children.length > 0 ? readMapping(lines, children) : scalarOf(entry.value),
      ];
    }),
  );

export const parseYaml = (yaml) => {
  const lines = splitLines(yaml);
  return readMapping(lines, childrenOf(lines, documentOf(lines)));
};

const addEntry = (lines, path, value) => {
  const parent = findEntry(lines, path.slice(0, -1));
  const indent = " ".repeat(childIndentOf(lines, parent));
  const lineEnd = fileLineEndOf(lines);
  const above = lines
    .slice(0, parent.end)
    .map((line) => (isLineOpen(line) ? `${line}${lineEnd}` : line));
  return [...above, `${indent}${path.at(-1)}:${value}${lineEnd}`, ...lines.slice(parent.end)];
};

export const prependYamlKey = (yaml, key) => {
  const lines = splitLines(yaml);
  const top = lines[0] === BYTE_ORDER_MARK ? 1 : 0;
  return lines.toSpliced(top, 0, `${key}:${fileLineEndOf(lines)}`).join("");
};

const setValue = (lines, { at }, value) => {
  const line = lines[at];
  return lines.with(at, `${line.slice(0, line.indexOf(":") + 1)}${value}${lineEndOf(line)}`);
};

const openMapping = (lines, path) => {
  if (path.length === 0) return lines;
  const opened = openMapping(lines, path.slice(0, -1));
  const entry = findEntry(opened, path);
  if (!entry) return addEntry(opened, path, "");
  const { value = "", comment } = entry;
  if (FILLED_FLOW_MAPPING.test(value) || ALIAS.test(value)) {
    throw new ConfigValueError(
      path.join("."),
      `config.yaml sets "${path.join(".")}" inline. Write its settings on lines of their own, then try again`,
    );
  }
  const isScalar = value !== "" && childrenOf(opened, entry).length === 0;
  return isScalar ? setValue(opened, entry, comment ? ` ${comment}` : "") : opened;
};

const setField = (lines, path, value) => {
  const entry = findEntry(lines, path);
  return entry ? setValue(lines, entry, ` ${value}`) : addEntry(lines, path, ` ${value}`);
};

export const setYamlFields = (yaml, path, fields) =>
  Object.entries(fields)
    .reduce(
      (lines, [field, value]) => setField(lines, [...path, field], value),
      openMapping(splitLines(yaml), path),
    )
    .join("");

export const removeYamlKey = (yaml, path) => {
  const lines = splitLines(yaml);
  const entry = findEntry(lines, path);
  if (!entry) return yaml;
  const remaining = lines.toSpliced(entry.at, 1);
  const parentPath = path.slice(0, -1);
  const parent = findEntry(remaining, parentPath);
  const isParentLeftBare = parentPath.length > 0 && parent.end === parent.at + 1 && !parent.comment;
  return isParentLeftBare ? removeYamlKey(remaining.join(""), parentPath) : remaining.join("");
};
