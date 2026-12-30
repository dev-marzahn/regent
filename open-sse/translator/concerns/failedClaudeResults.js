import { CLAUDE_BLOCK } from "../schema/index.js";
import { hoistFromToolResults, jsonTextBlock } from "./claudeAttachments.js";
import { nonempty } from "./geminiValues.js";

const FAILED_WITHOUT_TEXT = "The tool failed and returned no text.";
const TYPES_A_FAILURE_MAY_NOT_HOLD = new Set([CLAUDE_BLOCK.IMAGE, CLAUDE_BLOCK.DOCUMENT]);

const isFailedResult = (block) => block.type === CLAUDE_BLOCK.TOOL_RESULT && block.is_error;

const asTextBlock = (block) => (block.type === CLAUDE_BLOCK.TEXT ? block : jsonTextBlock(block));

function withTextOnly(result) {
  const { content } = result;
  if (nonempty(content)) return result;
  const hasBlocks = Array.isArray(content) && content.length > 0;
  return { ...result, content: hasBlocks ? content.map(asTextBlock) : FAILED_WITHOUT_TEXT };
}

export function withTextOnlyFailures(messages) {
  return hoistFromToolResults(messages, {
    types: TYPES_A_FAILURE_MAY_NOT_HOLD,
    isFrom: isFailedResult,
  }).map(({ role, content }) => ({
    role,
    content: content.map((block) => (isFailedResult(block) ? withTextOnly(block) : block)),
  }));
}
