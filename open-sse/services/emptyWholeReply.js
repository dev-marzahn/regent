import { extractReasoningText } from "../translator/concerns/reasoning.js";
import { RESPONSES_STATUS } from "../translator/schema/index.js";
import {
  isAnswerChoice,
  isBlankTextPart,
  isEmptyBlock,
  messageOfChoice,
} from "../utils/replyAnswer.js";

const FINISHED_STATUSES = new Set(Object.values(RESPONSES_STATUS));

function holdsThinking(message) {
  if (extractReasoningText(message).trim()) return true;
  return Array.isArray(message?.content) && !message.content.every(isEmptyBlock);
}

export function isEmptyChatReply({ choices }) {
  return (
    Array.isArray(choices) &&
    !choices.some((choice) => isAnswerChoice(choice) || holdsThinking(messageOfChoice(choice)))
  );
}

export function isEmptyClaudeMessage({ content }) {
  return Array.isArray(content) && content.every(isEmptyBlock);
}

export function isEmptyAntigravityReply({ response }) {
  const parts = response?.candidates?.[0]?.content?.parts;
  return Array.isArray(parts) && parts.every(isBlankTextPart);
}

export function isEmptyResponsesReply({ status, output }) {
  return FINISHED_STATUSES.has(status) && Array.isArray(output) && output.every(isEmptyBlock);
}
