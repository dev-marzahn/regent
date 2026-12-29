import {
  openAICompletionToClaudeMessage,
  parseToolArguments,
} from "../../translator/concerns/claudeMessage.js";
import { refusalExplanation } from "../../translator/response/claude-to-openai.js";
import { CLAUDE_BLOCK } from "../../translator/schema/index.js";

const TEXT_FIELD_BY_DELTA = {
  text_delta: "text",
  thinking_delta: "thinking",
  signature_delta: "signature",
};

function applyDelta(entry, delta) {
  const { block } = entry;
  if (delta?.type === "input_json_delta") {
    entry.inputJson += delta.partial_json ?? "";
  } else if (delta?.type === "citations_delta") {
    block.citations = [...(block.citations ?? []), delta.citation];
  } else {
    const field = TEXT_FIELD_BY_DELTA[delta?.type];
    if (field) block[field] = (block[field] ?? "") + (delta[field] ?? "");
  }
}

function finishedBlock({ block, inputJson }) {
  if (inputJson) return { ...block, input: parseToolArguments(inputJson) };
  return block.type === CLAUDE_BLOCK.TOOL_USE ? { input: {}, ...block } : block;
}

function hasContent(block) {
  if (block.type === CLAUDE_BLOCK.TEXT) return Boolean(block.text);
  if (block.type === CLAUDE_BLOCK.THINKING) return Boolean(block.thinking || block.signature);
  return true;
}

function contentBlocks(events) {
  const entries = [];
  const entryByIndex = new Map();
  const open = (index, block) => {
    const entry = { block: { ...block }, inputJson: "" };
    entries.push(entry);
    entryByIndex.set(index, entry);
  };

  for (const event of events) {
    if (event?.type === "content_block_start" && event.content_block) {
      open(event.index, event.content_block);
    } else if (event?.type === "content_block_delta" && entryByIndex.has(event.index)) {
      applyDelta(entryByIndex.get(event.index), event.delta);
    } else if (event?.type === "message_delta") {
      const text = refusalExplanation(event.delta);
      if (text) open(null, { type: CLAUDE_BLOCK.TEXT, text });
    }
  }
  return entries.map(finishedBlock).filter(hasContent);
}

function lastReportedUsage(events, field) {
  const value = events.map((event) => (event?.message ?? event)?.usage?.[field]).findLast(Boolean);
  return value && { [field]: value };
}

export function claudeReplyFromSSE(events, completion) {
  const message = openAICompletionToClaudeMessage(completion);
  const content = contentBlocks(events);
  return {
    ...message,
    ...(content.length > 0 && { content }),
    usage: {
      ...message.usage,
      ...lastReportedUsage(events, "cache_creation"),
      ...lastReportedUsage(events, "server_tool_use"),
    },
  };
}
