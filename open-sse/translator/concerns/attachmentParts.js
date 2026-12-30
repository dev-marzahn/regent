import { CLAUDE_BLOCK, DEFAULT_IMAGE_MIME, OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { fileText, fileTextPart } from "./file.js";
import { nonempty } from "./geminiValues.js";
import { encodeDataUri, isWebAddress, parseDataUri } from "./image.js";

const PDF = "application/pdf";
const IMAGE_TYPES = new Set([
  OPENAI_BLOCK.IMAGE_URL,
  OPENAI_BLOCK.IMAGE,
  RESPONSES_ITEM.INPUT_IMAGE,
]);
const FILE_TYPES = new Set([OPENAI_BLOCK.FILE, CLAUDE_BLOCK.DOCUMENT, RESPONSES_ITEM.INPUT_FILE]);

export const isImagePart = (part) => IMAGE_TYPES.has(part?.type);
export const isFilePart = (part) => FILE_TYPES.has(part?.type);
export const isAttachment = (part) => isImagePart(part) || isFilePart(part);
export const holdsAttachment = (content) => Array.isArray(content) && content.some(isAttachment);

export function imageAddress({ image_url, source, image }) {
  if (source?.type === "base64" && nonempty(source.data)) {
    return encodeDataUri(source.media_type || DEFAULT_IMAGE_MIME, source.data);
  }
  const address = source?.url ?? image_url?.url ?? image_url ?? image;
  return isWebAddress(address) || parseDataUri(address) ? address : null;
}

export const inlineImage = (part) => (isImagePart(part) ? parseDataUri(imageAddress(part)) : null);

function subjectOf(part) {
  if (isImagePart(part)) return "Image";
  const name = part.file?.filename ?? part.filename ?? part.title;
  return nonempty(name) ? `File ${JSON.stringify(name)}` : "File";
}

export const leftOutNote = (part) =>
  `[${subjectOf(part)} left out: it can't be passed on to this provider.]`;

export const chatText = (text) => ({ type: OPENAI_BLOCK.TEXT, text });
const noteFor = (part) => chatText(leftOutNote(part));

function chatImageFrom(part) {
  const url = imageAddress(part);
  if (!url) return noteFor(part);
  if (part.type === OPENAI_BLOCK.IMAGE_URL) return part;
  const detail = part.type === RESPONSES_ITEM.INPUT_IMAGE ? { detail: part.detail || "auto" } : {};
  return { type: OPENAI_BLOCK.IMAGE_URL, image_url: { url, ...detail } };
}

function chatFileFrom(part) {
  const { filename, file_data, file_id } = part;
  if (nonempty(file_data)) return { type: OPENAI_BLOCK.FILE, file: { filename, file_data } };
  return nonempty(file_id) ? { type: OPENAI_BLOCK.FILE, file: { file_id } } : noteFor(part);
}

export const isBlankText = ({ type, text }) => type === OPENAI_BLOCK.TEXT && !nonempty(text);

function chatPartsFromBlocks(content) {
  const blocks = typeof content === "string" ? chatText(content) : content;
  return [blocks]
    .flat()
    .flatMap(chatPartsFrom)
    .filter((part) => !isBlankText(part));
}

function chatPartsFromDocument(block) {
  const { source, title } = block;
  if (source?.type === "base64" && nonempty(source.data)) {
    const file_data = encodeDataUri(source.media_type || PDF, source.data);
    return [{ type: OPENAI_BLOCK.FILE, file: { filename: title || "document.pdf", file_data } }];
  }
  if (source?.type === "text" && nonempty(source.data)) {
    return [chatText(fileText(title, source.data))];
  }
  const parts = source?.type === "content" ? chatPartsFromBlocks(source.content) : [];
  return parts.length > 0 ? parts : [noteFor(block)];
}

export function chatPartsFrom(part) {
  switch (part?.type) {
    case RESPONSES_ITEM.INPUT_TEXT:
    case RESPONSES_ITEM.OUTPUT_TEXT:
      return [chatText(part.text)];
    case OPENAI_BLOCK.IMAGE_URL:
    case OPENAI_BLOCK.IMAGE:
    case RESPONSES_ITEM.INPUT_IMAGE:
      return [chatImageFrom(part)];
    case OPENAI_BLOCK.FILE:
      return [part.file ? part : noteFor(part)];
    case RESPONSES_ITEM.INPUT_FILE:
      return [chatFileFrom(part)];
    case CLAUDE_BLOCK.DOCUMENT:
      return chatPartsFromDocument(part);
    default:
      return part ? [part] : [];
  }
}

const chatPartAsText = (part) => part.text ?? fileTextPart(part) ?? leftOutNote(part);

export const attachmentAsText = (part) =>
  isAttachment(part) ? chatPartsFrom(part).map(chatPartAsText).join("\n") : null;

export function textsAndInlineImages(parts) {
  const texts = [];
  const images = [];
  for (const part of parts.flatMap(chatPartsFrom)) {
    const image = inlineImage(part);
    const text = part.text || attachmentAsText(part);
    if (image) images.push(image);
    else if (text) texts.push(String(text));
  }
  return { texts, images };
}
