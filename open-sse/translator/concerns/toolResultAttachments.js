import { ROLE } from "../schema/index.js";
import {
  chatPartsFrom,
  chatText,
  holdsAttachment,
  isAttachment,
  isFilePart,
  isImagePart,
} from "./attachmentParts.js";
import { nonempty } from "./geminiValues.js";
import { ATTACHED_BELOW, isTextPart, jsonWithoutBase64 } from "./partText.js";

function labelled(kind, callId, parts) {
  return parts.length > 0 ? [chatText(`[${kind} from tool result ${callId}]`), ...parts] : [];
}

export function chatResultFromParts(callId, parts) {
  const chatParts = parts.flatMap(chatPartsFrom);
  const attachments = [
    ...labelled("Image", callId, chatParts.filter(isImagePart)),
    ...labelled("File", callId, chatParts.filter(isFilePart)),
  ];
  const text = chatParts
    .filter(isTextPart)
    .map((part) => part.text)
    .join("\n");
  if (nonempty(text)) return { content: text, attachments };
  return {
    content: attachments.length > 0 ? ATTACHED_BELOW : jsonWithoutBase64(parts),
    attachments,
  };
}

function textOrAttachment(part) {
  if (isTextPart(part) || isAttachment(part)) return part;
  return chatText(typeof part === "string" ? part : jsonWithoutBase64(part));
}

export function chatResultFromToolOutput({ call_id, output }) {
  if (typeof output === "string") return { content: output, attachments: [] };
  if (!Array.isArray(output)) return { content: jsonWithoutBase64(output), attachments: [] };
  return chatResultFromParts(call_id, output.map(textOrAttachment));
}

export function withAttachmentsBehindResults(messages) {
  if (!Array.isArray(messages)) return messages;
  const sent = [];
  let waiting = [];
  const sendWaiting = () => {
    if (waiting.length > 0) sent.push({ role: ROLE.USER, content: waiting });
    waiting = [];
  };
  for (const message of messages) {
    if (message?.role !== ROLE.TOOL) {
      sendWaiting();
      sent.push(message);
    } else if (holdsAttachment(message.content)) {
      const { content, attachments } = chatResultFromParts(message.tool_call_id, message.content);
      sent.push({ ...message, content });
      waiting.push(...attachments);
    } else {
      sent.push(message);
    }
  }
  sendWaiting();
  return sent;
}
