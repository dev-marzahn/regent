import { CLAUDE_BLOCK, RESPONSES_ITEM, RESPONSES_STATUS } from "../translator/schema/index.js";

const OUTPUT_FIELDS_BY_TYPE = new Map([
  [CLAUDE_BLOCK.TEXT, ["text"]],
  [CLAUDE_BLOCK.THINKING, ["thinking", "signature"]],
  [CLAUDE_BLOCK.REDACTED_THINKING, ["data"]],
  [RESPONSES_ITEM.MESSAGE, ["content"]],
  [RESPONSES_ITEM.OUTPUT_TEXT, ["text"]],
  [RESPONSES_ITEM.REFUSAL, ["refusal"]],
  [RESPONSES_ITEM.REASONING, ["summary", "content", "encrypted_content"]],
  [RESPONSES_ITEM.SUMMARY_TEXT, ["text"]],
  [RESPONSES_ITEM.REASONING_TEXT, ["text"]],
]);

const FINISHED_STATUSES = new Set(Object.values(RESPONSES_STATUS));

function isEmptyField(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  return Array.isArray(value) && value.every(isEmptyBlock);
}

function isEmptyBlock(block) {
  const outputFields = OUTPUT_FIELDS_BY_TYPE.get(block?.type);
  return outputFields !== undefined && outputFields.every((field) => isEmptyField(block[field]));
}

export function isEmptyClaudeMessage({ content }) {
  return Array.isArray(content) && content.every(isEmptyBlock);
}

function isBlankTextPart(part) {
  if (typeof part?.text !== "string" || part.text.trim()) return false;
  return Object.keys(part).every((key) => key === "text" || key === "thought");
}

export function isEmptyAntigravityReply({ response }) {
  const parts = response?.candidates?.[0]?.content?.parts;
  return Array.isArray(parts) && parts.every(isBlankTextPart);
}

export function isEmptyResponsesReply({ status, output }) {
  return FINISHED_STATUSES.has(status) && Array.isArray(output) && output.every(isEmptyBlock);
}
