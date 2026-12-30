import { OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { nonempty } from "./geminiValues.js";

const TEXT_PARTS = new Set([
  OPENAI_BLOCK.TEXT,
  RESPONSES_ITEM.INPUT_TEXT,
  RESPONSES_ITEM.OUTPUT_TEXT,
]);
const BASE64_KEYS = new Set(["data", "blob", "file_data", "bytes", "base64", "b64_json"]);
const BASE64_DATA_URI = /^data:[^,]*;base64,/i;
const BASE64_PAYLOAD = /^[\w+/-]+={0,2}$/;
const MIXED_CHARACTERS = [/[A-Z]/, /[a-z]/, /\d/];
const LONG_RUN_LENGTH = 200;
const WRAPPED_LINE_LENGTH = 60;
const LONGEST_USUAL_PATH_SEGMENT = 20;

export const ATTACHED_BELOW = "(attached below)";

export const isTextPart = (part) => TEXT_PARTS.has(part?.type) && typeof part.text === "string";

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

export const withoutBase64 = (key, value) =>
  nonempty(value) && isBase64(key, value) ? "[base64 left out]" : value;

export const jsonWithoutBase64 = (value) => JSON.stringify(value, withoutBase64);
