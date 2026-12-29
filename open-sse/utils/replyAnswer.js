import { CLAUDE_BLOCK, RESPONSES_ITEM } from "../translator/schema/index.js";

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
const THINKING_TYPES = new Set([
  CLAUDE_BLOCK.THINKING,
  CLAUDE_BLOCK.REDACTED_THINKING,
  RESPONSES_ITEM.REASONING,
]);
const MESSAGE_ANSWER_FIELDS = [
  "content",
  "refusal",
  "tool_calls",
  "function_call",
  "images",
  "audio",
];

const hasSome = (list, test) => Array.isArray(list) && list.some(test);

function isEmptyField(value) {
  if (value === null || value === undefined) return true;
  if (typeof value === "string") return value.trim() === "";
  return Array.isArray(value) && value.every(isEmptyBlock);
}

export function isEmptyBlock(block) {
  const outputFields = OUTPUT_FIELDS_BY_TYPE.get(block?.type);
  return outputFields !== undefined && outputFields.every((field) => isEmptyField(block[field]));
}

export function isBlankTextPart(part) {
  if (typeof part?.text !== "string" || part.text.trim()) return false;
  return Object.keys(part).every((key) => key === "text" || key === "thought");
}

const isAnswerBlock = (block) => !THINKING_TYPES.has(block?.type) && !isEmptyBlock(block);
const isAnswerField = (value) =>
  Array.isArray(value) ? value.some(isAnswerBlock) : !isEmptyField(value);
const isAnswerPart = (part) => !part?.thought && !isBlankTextPart(part);

const isAnswerMessage = (message) =>
  MESSAGE_ANSWER_FIELDS.some((field) => isAnswerField(message?.[field]));

export const messageOfChoice = (choice) => choice?.message || choice?.delta;

export const isAnswerChoice = (choice) =>
  isAnswerField(choice?.text) || isAnswerMessage(messageOfChoice(choice));

export const holdsAnswer = ({ choices, message, candidates, content, output }) =>
  hasSome(choices, isAnswerChoice) ||
  hasSome(candidates, (candidate) => hasSome(candidate?.content?.parts, isAnswerPart)) ||
  isAnswerMessage(message) ||
  isAnswerField(content) ||
  isAnswerField(output);
