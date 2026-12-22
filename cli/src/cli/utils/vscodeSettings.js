const { createScanner, getNodeValue, parseTree, SyntaxKind } = require("jsonc-parser");

const BYTE_ORDER_MARK = "\uFEFF";
const DEFAULT_INDENT = "  ";
const SPACING = [SyntaxKind.Trivia, SyntaxKind.LineBreakTrivia];

const blankByteOrderMark = (text) =>
  text.startsWith(BYTE_ORDER_MARK) ? ` ${text.slice(1)}` : text;
const endOf = ({ offset, length }) => offset + length;
const cut = (text, start, end) => text.slice(0, start) + text.slice(end);
const hasLineBreak = (text) => /[\r\n]/.test(text);
const lineEndingOf = (text) => text.match(/\r\n|\n|\r/)?.[0] ?? "\n";
const lineBefore = (text, offset) => text.slice(0, offset).match(/[^\r\n]*$/)[0];
const indentAt = (text, offset) => lineBefore(text, offset).match(/^[ \t]*/)[0];
const isObject = (value) => value !== null && typeof value === "object" && !Array.isArray(value);
const isSameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b);

function parseRoot(text) {
  const errors = [];
  const options = { allowTrailingComma: true, allowEmptyContent: true };
  const root = parseTree(blankByteOrderMark(text), errors, options);
  if (errors.length > 0 || (root && root.type !== "object")) {
    throw new Error("VS Code's settings are not a valid JSON object");
  }
  return root;
}

const membersOf = (object, key) =>
  object.children.filter((member) => member.children[0].value === key);
const objectAt = (text, path) =>
  path.reduce((object, key) => membersOf(object, key).at(-1).children[1], parseRoot(text));

function tokensBetween(text, start, end) {
  const scanner = createScanner(text);
  scanner.setPosition(start);
  const tokens = [];
  for (let kind = scanner.scan(); scanner.getTokenOffset() < end; kind = scanner.scan()) {
    tokens.push({ kind, offset: scanner.getTokenOffset(), length: scanner.getTokenLength() });
  }
  return tokens.filter(({ kind }) => !SPACING.includes(kind));
}
const commaBetween = (text, start, end) =>
  tokensBetween(text, start, end).find(({ kind }) => kind === SyntaxKind.CommaToken);

function cutWithItsSpacing(text, start, end) {
  const spaceBefore = lineBefore(text, start).match(/[ \t]*$/)[0].length;
  const isFirstOnLine = spaceBefore === lineBefore(text, start).length;
  if (!isFirstOnLine) return cut(text, start - spaceBefore, end);
  const restOfLine = text.slice(end).match(/^[ \t]*(\r\n|\n|\r)/)?.[0];
  return restOfLine
    ? cut(text, start - spaceBefore, end + restOfLine.length)
    : cut(text, start, end);
}

function keepLastMembers(text, path, key, count) {
  const object = objectAt(text, path);
  const members = membersOf(object, key);
  if (members.length <= count) return text;
  const [member] = members;
  const index = object.children.indexOf(member);
  const previous = object.children[index - 1];
  const nextOffset = object.children[index + 1]?.offset ?? endOf(object) - 1;
  const comma =
    commaBetween(text, endOf(member), nextOffset) ??
    (previous && commaBetween(text, endOf(previous), member.offset));
  const withoutComma = comma ? cut(text, comma.offset, endOf(comma)) : text;
  const start = member.offset - (comma?.offset < member.offset ? 1 : 0);
  const withoutMember = cutWithItsSpacing(withoutComma, start, start + member.length);
  return keepLastMembers(withoutMember, path, key, count);
}
const removeMembers = (text, path, key) => keepLastMembers(text, path, key, 0);
const removeShadowedMembers = (text, path, key) => keepLastMembers(text, path, key, 1);

function formatValue(text, value, indent) {
  const [firstMember] = parseRoot(text).children;
  const step = (firstMember && indentAt(text, firstMember.offset)) || DEFAULT_INDENT;
  return JSON.stringify(value, null, step).replaceAll("\n", lineEndingOf(text) + indent);
}

function addMember(text, object, key, value) {
  const eol = lineEndingOf(text);
  const last = object.children.at(-1);
  const lastEnd = last ? endOf(last) : object.offset + 1;
  const closingBrace = endOf(object) - 1;
  const trailing = tokensBetween(text, lastEnd, closingBrace);
  const hasTrailingComma = trailing.some(({ kind }) => kind === SyntaxKind.CommaToken);
  const contentEnd = trailing.length > 0 ? endOf(trailing.at(-1)) : lastEnd;
  const spaceAtLineEnd = text.slice(contentEnd).match(/^[ \t]*(?=[\r\n])/)?.[0] ?? "";
  const insertAt = contentEnd + spaceAtLineEnd.length;
  const head = text.slice(0, lastEnd) + (last && !hasTrailingComma ? "," : "");
  const tail = text.slice(insertAt);
  const withMember = (gap, json) =>
    `${head}${text.slice(lastEnd, insertAt)}${gap}${JSON.stringify(key)}: ${json}${hasTrailingComma ? "," : ""}`;

  const isOnOneLine = !hasLineBreak(text.slice(object.offset, closingBrace));
  if (last && isOnOneLine) return withMember(" ", JSON.stringify(value)) + tail;
  const objectIndent = indentAt(text, object.offset);
  const indent = last ? indentAt(text, last.offset) : objectIndent + DEFAULT_INDENT;
  const closing = isOnOneLine ? eol + objectIndent : "";
  return withMember(eol + indent, formatValue(text, value, indent)) + closing + tail;
}

function setMember(text, path, key, value) {
  const object = objectAt(text, path);
  const [member] = membersOf(object, key);
  if (!member) return addMember(text, object, key, value);
  const node = member.children[1];
  const current = getNodeValue(node);
  if (isObject(current) && isObject(value)) {
    const remove = Object.keys(current).filter((field) => !Object.hasOwn(value, field));
    return editMembers(text, [...path, key], { set: value, remove });
  }
  if (isSameJson(current, value)) return text;
  const json = formatValue(text, value, indentAt(text, member.offset));
  return text.slice(0, node.offset) + json + text.slice(endOf(node));
}

function editMembers(text, path, { set, remove }) {
  const kept = remove.reduce((current, key) => removeMembers(current, path, key), text);
  return Object.entries(set).reduce(
    (current, [key, value]) =>
      setMember(removeShadowedMembers(current, path, key), path, key, value),
    kept,
  );
}

function withEmptyObject(text) {
  const eol = lineEndingOf(text);
  const isAtLineStart = ["", BYTE_ORDER_MARK].includes(lineBefore(text, text.length));
  return `${text}${isAtLineStart ? "" : eol}{${eol}}${eol}`;
}

const decodeVscodeSettings = (bytes) =>
  new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(bytes);

function parseVscodeSettings(text) {
  const root = parseRoot(text);
  return root ? getNodeValue(root) : {};
}

function editVscodeSettings(text, { set = {}, remove = [] }) {
  if (parseRoot(text)) return editMembers(text, [], { set, remove });
  if (Object.keys(set).length === 0) return text;
  return editMembers(withEmptyObject(text), [], { set, remove: [] });
}

module.exports = { decodeVscodeSettings, parseVscodeSettings, editVscodeSettings };
