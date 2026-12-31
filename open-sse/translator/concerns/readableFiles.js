import { CLAUDE_BLOCK, OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { isFilePart, leftOutNote } from "./attachmentParts.js";
import { isTextType } from "./file.js";
import { attachedFile, fileTypeOf } from "./fileType.js";
import { nonempty } from "./geminiValues.js";
import { encodeDataUri } from "./image.js";

const TEXT_SOURCES = new Set(["text", "content"]);

function noteInPlaceOf(part) {
  const isResponsesPart = part.type === RESPONSES_ITEM.INPUT_FILE;
  const type = isResponsesPart ? RESPONSES_ITEM.INPUT_TEXT : OPENAI_BLOCK.TEXT;
  return { type, text: leftOutNote(part) };
}

function labelled(part, type, base64) {
  if (part.source) return { ...part, source: { ...part.source, media_type: type } };
  const file_data = encodeDataUri(type, base64);
  return part.file ? { ...part, file: { ...part.file, file_data } } : { ...part, file_data };
}

function readableFilePart(part, readableTypes) {
  if (TEXT_SOURCES.has(part.source?.type)) return part;
  const file = attachedFile(part);
  const type = fileTypeOf(file);
  if (!readableTypes.has(type) && !isTextType(type)) return noteInPlaceOf(part);
  const needsLabel = nonempty(file.base64) && file.declaredType !== type;
  return needsLabel ? labelled(part, type, file.base64) : part;
}

export function withReadableFiles(body, readableTypes) {
  const readable = (part) => {
    if (part?.type === CLAUDE_BLOCK.TOOL_RESULT) return withReadableParts(part, "content");
    return isFilePart(part) ? readableFilePart(part, readableTypes) : part;
  };
  const withReadableParts = (holder, field) =>
    Array.isArray(holder?.[field]) ? { ...holder, [field]: holder[field].map(readable) } : holder;
  const inTurn = (turn) => withReadableParts(withReadableParts(turn, "content"), "output");
  const inTurns = (holder, field) =>
    Array.isArray(holder[field]) ? { ...holder, [field]: holder[field].map(inTurn) } : holder;

  return inTurns(inTurns(body, "messages"), "input");
}
