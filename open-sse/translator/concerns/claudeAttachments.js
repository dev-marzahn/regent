import { CLAUDE_BLOCK, OPENAI_BLOCK, ROLE } from "../schema/index.js";
import {
  chatPartsFrom,
  imageAddress,
  isAttachment,
  isBlankText,
  leftOutNote,
} from "./attachmentParts.js";
import { fileTextPart } from "./file.js";
import { parseDataUri } from "./image.js";
import { ATTACHED_BELOW, isTextPart, jsonWithoutBase64, withoutBase64 } from "./partText.js";

const BLOCKS_KEPT_AS_SENT = new Set([CLAUDE_BLOCK.SEARCH_RESULT, CLAUDE_BLOCK.TOOL_REFERENCE]);

export const textBlock = (text) => ({ type: CLAUDE_BLOCK.TEXT, text });

const imageBlock = (source) => ({ type: CLAUDE_BLOCK.IMAGE, source });

const inlineSource = ({ mimeType, base64 }) => ({
  type: "base64",
  media_type: mimeType,
  data: base64,
});

function blockFromImageUrl(url) {
  const inline = parseDataUri(url);
  return imageBlock(inline ? inlineSource(inline) : { type: "url", url });
}

function blockFromFile(part) {
  const inline = parseDataUri(part.file?.file_data);
  if (inline?.mimeType === "application/pdf") {
    return { type: CLAUDE_BLOCK.DOCUMENT, source: inlineSource(inline) };
  }
  return textBlock(fileTextPart(part) ?? leftOutNote(part));
}

function blockFromChatPart(part) {
  if (part.type === OPENAI_BLOCK.IMAGE_URL) return blockFromImageUrl(imageAddress(part));
  return part.type === OPENAI_BLOCK.FILE ? blockFromFile(part) : textBlock(part.text);
}

export function claudeBlocksFromAttachment(part) {
  if (part.type === CLAUDE_BLOCK.IMAGE && part.source) return [imageBlock(part.source)];
  if (part.type === CLAUDE_BLOCK.DOCUMENT && part.source) return [part];
  return chatPartsFrom(part).map(blockFromChatPart);
}

export const jsonTextBlock = (part) => textBlock(jsonWithoutBase64(part));

function blocksFromResultPart(part) {
  if (typeof part === "string") return textBlock(withoutBase64("", part));
  if (BLOCKS_KEPT_AS_SENT.has(part.type)) return part;
  if (isTextPart(part)) return textBlock(part.text);
  return isAttachment(part) ? claudeBlocksFromAttachment(part) : jsonTextBlock(part);
}

export function claudeToolResultContent(content) {
  if (typeof content === "string" || content === null || content === undefined) return content;
  return [content]
    .flat()
    .filter((part) => part !== null && part !== undefined)
    .flatMap(blocksFromResultPart)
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
      return { ...block, content: rest.length > 0 ? rest : [textBlock(ATTACHED_BELOW)] };
    });
    return hoisted.length > 0 ? { ...message, content: [...content, ...hoisted] } : message;
  });
}
