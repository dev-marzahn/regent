import { CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM, ROLE } from "../schema/index.js";
import { fileTextPart } from "./file.js";
import { nonempty } from "./geminiValues.js";
import { parseDataUri } from "./image.js";

const TEXT_PARTS = new Set([
  OPENAI_BLOCK.TEXT,
  RESPONSES_ITEM.INPUT_TEXT,
  RESPONSES_ITEM.OUTPUT_TEXT,
]);
const BLOCKS_KEPT_AS_SENT = new Set([
  CLAUDE_BLOCK.DOCUMENT,
  CLAUDE_BLOCK.SEARCH_RESULT,
  CLAUDE_BLOCK.TOOL_REFERENCE,
]);
const BASE64_KEYS = new Set(["data", "blob", "file_data", "bytes", "base64", "b64_json"]);
const BASE64_DATA_URI = /^data:[^,]*;base64,/i;
const BASE64_PAYLOAD = /^[\w+/-]+={0,2}$/;
const MIXED_CHARACTERS = [/[A-Z]/, /[a-z]/, /\d/];
const LONG_RUN_LENGTH = 200;
const WRAPPED_LINE_LENGTH = 60;
const LONGEST_USUAL_PATH_SEGMENT = 20;

export const textBlock = (text) => ({ type: CLAUDE_BLOCK.TEXT, text });

const imageBlock = (source) => ({ type: CLAUDE_BLOCK.IMAGE, source });

const inlineSource = ({ mimeType, base64 }) => ({
  type: "base64",
  media_type: mimeType,
  data: base64,
});

function blockFromImageUrl(url) {
  const inline = parseDataUri(url);
  if (inline) return imageBlock(inlineSource(inline));
  return /^https?:\/\//.test(url) ? imageBlock({ type: "url", url }) : null;
}

function blockFromFile(part) {
  const inline = parseDataUri(part.file?.file_data);
  if (inline?.mimeType === "application/pdf") {
    return { type: CLAUDE_BLOCK.DOCUMENT, source: inlineSource(inline) };
  }
  const text = fileTextPart(part);
  return text ? textBlock(text) : null;
}

export function claudeBlockFromAttachment(part) {
  if (part.type === OPENAI_BLOCK.IMAGE_URL) return blockFromImageUrl(part.image_url?.url);
  if (part.type === OPENAI_BLOCK.IMAGE && part.source) return imageBlock(part.source);
  if (part.type === OPENAI_BLOCK.FILE) return blockFromFile(part);
  return null;
}

const isPadded = (payload) => payload.endsWith("=") && payload.length % 4 === 0;

const isPath = (payload) =>
  payload.split(/\/+/).length > payload.length / LONGEST_USUAL_PATH_SEGMENT;

const isLongEncodedRun = (lines, payload) =>
  payload.length >= LONG_RUN_LENGTH &&
  lines.slice(0, -1).every((line) => line.length >= WRAPPED_LINE_LENGTH) &&
  MIXED_CHARACTERS.every((characters) => characters.test(payload)) &&
  !isPath(payload);

function isBase64(key, text) {
  if (BASE64_DATA_URI.test(text)) return true;
  const lines = text.trim().split(/\r?\n/);
  const payload = lines.join("");
  if (!BASE64_PAYLOAD.test(payload)) return false;
  return (BASE64_KEYS.has(key) && isPadded(payload)) || isLongEncodedRun(lines, payload);
}

const withoutBase64 = (key, value) =>
  nonempty(value) && isBase64(key, value) ? "[base64 left out]" : value;

export const jsonTextBlock = (part) => textBlock(JSON.stringify(part, withoutBase64));

function blockFromResultPart(part) {
  if (typeof part === "string") return textBlock(withoutBase64("", part));
  if (BLOCKS_KEPT_AS_SENT.has(part.type)) return part;
  if (TEXT_PARTS.has(part.type) && typeof part.text === "string") return textBlock(part.text);
  return claudeBlockFromAttachment(part) ?? jsonTextBlock(part);
}

const isBlankText = ({ type, text }) => type === CLAUDE_BLOCK.TEXT && !nonempty(text);

export function claudeToolResultContent(content) {
  if (typeof content === "string" || content === null || content === undefined) return content;
  return [content]
    .flat()
    .filter((part) => part !== null && part !== undefined)
    .map(blockFromResultPart)
    .filter((block) => !isBlankText(block));
}

export function hoistFromToolResults(messages, { types, isFrom = () => true }) {
  const isMoved = (part) => types.has(part?.type) && Boolean(part.source);

  return messages.map((message) => {
    if (message?.role !== ROLE.USER || !Array.isArray(message.content)) return message;
    const hoisted = [];
    const content = message.content.map((block) => {
      if (block?.type !== CLAUDE_BLOCK.TOOL_RESULT || !Array.isArray(block.content)) return block;
      const moved = isFrom(block) ? block.content.filter(isMoved) : [];
      if (moved.length === 0) return block;
      const rest = block.content.filter((part) => !isMoved(part));
      hoisted.push(textBlock(`[Attached to tool result ${block.tool_use_id}]`), ...moved);
      return { ...block, content: rest.length > 0 ? rest : [textBlock("(attached below)")] };
    });
    return hoisted.length > 0 ? { ...message, content: [...content, ...hoisted] } : message;
  });
}
