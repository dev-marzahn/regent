import { OPENAI_BLOCK, RESPONSES_ITEM } from "../schema/index.js";
import { nonempty } from "./geminiValues.js";
import { isWebAddress, parseDataUri } from "./image.js";
import { ATTACHED_BELOW, isTextPart, jsonWithoutBase64 } from "./partText.js";

const isLoadableImage = (part) =>
  part?.type === RESPONSES_ITEM.INPUT_IMAGE &&
  (parseDataUri(part.image_url) !== null || isWebAddress(part.image_url));

const isInlineFile = (part) =>
  part?.type === RESPONSES_ITEM.INPUT_FILE && parseDataUri(part.file_data) !== null;

export const chatImageFrom = ({ image_url, file_id, detail }) => ({
  type: OPENAI_BLOCK.IMAGE_URL,
  image_url: { url: image_url || file_id || "", detail: detail || "auto" },
});

const chatFileFrom = ({ filename, file_data }) => ({
  type: OPENAI_BLOCK.FILE,
  file: { filename, file_data },
});

function textOf(part) {
  if (typeof part === "string") return part;
  return isTextPart(part) ? part.text : jsonWithoutBase64(part);
}

export function attachedToResult(kind, callId, parts) {
  if (parts.length === 0) return [];
  return [{ type: OPENAI_BLOCK.TEXT, text: `[${kind} from tool result ${callId}]` }, ...parts];
}

function sortedParts(output) {
  const sorted = { images: [], files: [], texts: [] };
  for (const part of output) {
    if (isLoadableImage(part)) sorted.images.push(chatImageFrom(part));
    else if (isInlineFile(part)) sorted.files.push(chatFileFrom(part));
    else sorted.texts.push(textOf(part));
  }
  return sorted;
}

export function chatResultFromToolOutput({ call_id, output }) {
  if (typeof output === "string") return { content: output, attachments: [] };
  if (!Array.isArray(output)) return { content: jsonWithoutBase64(output), attachments: [] };

  const { images, files, texts } = sortedParts(output);
  const attachments = [
    ...attachedToResult("Image", call_id, images),
    ...attachedToResult("File", call_id, files),
  ];
  const text = texts.join("\n");
  if (nonempty(text)) return { content: text, attachments };
  return {
    content: attachments.length > 0 ? ATTACHED_BELOW : jsonWithoutBase64(output),
    attachments,
  };
}
