import { withFailureOf } from "../../rtk/failedToolResult.js";
import { CLAUDE_BLOCK, OPENAI_BLOCK, ROLE } from "../schema/index.js";
import { chatPartsFrom } from "./attachmentParts.js";
import { collapseTextParts } from "./message.js";
import { getToolCallIds } from "./toolCall.js";
import { chatResultFromToolOutput } from "./toolResultAttachments.js";

export const chatCallFrom = ({ id, name, input }) => ({
  id,
  type: OPENAI_BLOCK.FUNCTION,
  function: { name, arguments: JSON.stringify(input || {}) },
});

export const toolMessageFrom = (resultBlock, content) =>
  withFailureOf(resultBlock, {
    role: ROLE.TOOL,
    tool_call_id: resultBlock.tool_use_id,
    content,
  });

export function messageWithCalls({ content: _content, ...message }, parts, toolCalls, opts) {
  return {
    ...message,
    ...(parts.length > 0 && { content: collapseTextParts(parts, opts) }),
    tool_calls: toolCalls,
  };
}

const holdsBlock = ({ content }, type) =>
  Array.isArray(content) && content.some((block) => block?.type === type);

export const sendsCallsAsBlocks = (message) =>
  message.role === ROLE.ASSISTANT &&
  !message.tool_calls &&
  holdsBlock(message, CLAUDE_BLOCK.TOOL_USE);

export function withTextBeforeCalls(blocks) {
  const isText = ({ type }) => type === CLAUDE_BLOCK.TEXT;
  const firstCall = blocks.findIndex(({ type }) => type === CLAUDE_BLOCK.TOOL_USE);
  const fromFirstCall = blocks.slice(firstCall);
  return [
    ...blocks.slice(0, firstCall),
    ...fromFirstCall.filter(isText),
    ...fromFirstCall.filter((block) => !isText(block)),
  ];
}

export const idsOfCallBlocks = (messages) =>
  new Set(messages.filter(sendsCallsAsBlocks).flatMap(getToolCallIds));

export function withResultsBehindCallBlocks(messages, opts) {
  const sent = [];
  const answerPositions = new Map();
  const isAwaited = (callId) => answerPositions.has(callId);
  const answer = (callId, toolMessage) => {
    sent[answerPositions.get(callId)] = toolMessage;
  };

  const partsBeside = (block) => {
    if (block?.type !== CLAUDE_BLOCK.TOOL_RESULT) return chatPartsFrom(block);
    if (!isAwaited(block.tool_use_id)) return [block];
    const { content, attachments } = chatResultFromToolOutput({
      call_id: block.tool_use_id,
      output: block.content ?? "",
    });
    answer(block.tool_use_id, toolMessageFrom(block, content));
    return attachments;
  };

  const answersCallBlock = (message) =>
    message.role === ROLE.USER &&
    holdsBlock(message, CLAUDE_BLOCK.TOOL_RESULT) &&
    message.content.some((block) => isAwaited(block?.tool_use_id));

  for (const message of messages) {
    const callIds = getToolCallIds(message);
    callIds.forEach((callId) => answerPositions.delete(callId));

    if (sendsCallsAsBlocks(message)) {
      sent.push({ ...message, content: message.content.flatMap(chatPartsFrom) });
      for (const callId of callIds) {
        answerPositions.set(callId, sent.length);
        sent.push({ role: ROLE.TOOL, tool_call_id: callId, content: "" });
      }
    } else if (message.role === ROLE.TOOL && isAwaited(message.tool_call_id)) {
      answer(message.tool_call_id, message);
    } else if (answersCallBlock(message)) {
      const parts = message.content.flatMap(partsBeside);
      if (parts.length > 0) sent.push({ ...message, content: collapseTextParts(parts, opts) });
    } else {
      sent.push(message);
    }
  }
  return sent;
}
