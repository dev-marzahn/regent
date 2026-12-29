import { DEFAULT_ERROR_MESSAGES } from "../config/errorConfig.js";
import { extractReasoningText } from "../translator/concerns/reasoning.js";
import { FORMATS } from "../translator/formats.js";
import { RESPONSES_EVENT } from "../translator/schema/index.js";
import { errorInStreamEvent } from "./errorInReply.js";
import {
  isKnownResponsesError,
  parseResponsesFailure,
  statusOfReportedError,
  upstreamErrorMessage,
} from "./providerError.js";
import { reportedError } from "./responsesFailure.js";

const RESPONSES_THINKING_EVENTS = new Set([
  RESPONSES_EVENT.REASONING_TEXT_DELTA,
  RESPONSES_EVENT.REASONING_SUMMARY_TEXT_DELTA,
]);

const textOf = (value) => (typeof value === "string" ? value : "");
const joinedText = (parts) => parts.map((part) => textOf(part?.text)).join("");

function readChatChunk({ choices }) {
  const delta = choices?.[0]?.delta;
  const content = Array.isArray(delta?.content) ? joinedText(delta.content) : delta?.content;
  return { content, thinking: extractReasoningText(delta) };
}

const readClaudeEvent = ({ delta }) => ({ content: delta?.text, thinking: delta?.thinking });

const readOllamaLine = ({ message }) => ({
  content: message?.content,
  thinking: message?.thinking,
});

function readResponsesEvent({ type, delta }) {
  if (type === RESPONSES_EVENT.OUTPUT_TEXT_DELTA) return { content: delta };
  return RESPONSES_THINKING_EVENTS.has(type) ? { thinking: delta } : {};
}

function readGeminiChunk(event) {
  const parts = [(event.response ?? event).candidates?.[0]?.content?.parts].flat();
  return {
    content: joinedText(parts.filter((part) => !part?.thought)),
    thinking: joinedText(parts.filter((part) => part?.thought)),
  };
}

const ANSWER_READERS = new Map([
  [FORMATS.CLAUDE, readClaudeEvent],
  [FORMATS.OLLAMA, readOllamaLine],
  [FORMATS.OPENAI_RESPONSES, readResponsesEvent],
  [FORMATS.GEMINI, readGeminiChunk],
  [FORMATS.GEMINI_CLI, readGeminiChunk],
  [FORMATS.VERTEX, readGeminiChunk],
  [FORMATS.ANTIGRAVITY, readGeminiChunk],
]);

function statusOfStreamError(event, error, providerFormat) {
  if (providerFormat === FORMATS.OPENAI_RESPONSES) {
    const reported = reportedError(event.type, event);
    if (isKnownResponsesError(reported)) return parseResponsesFailure(reported).statusCode;
  }
  return statusOfReportedError(error);
}

function failureIn(event, error, providerFormat) {
  const status = statusOfStreamError(event, error, providerFormat);
  const defaultMessage = DEFAULT_ERROR_MESSAGES[status] ?? `Upstream error: ${status}`;
  return { error: upstreamErrorMessage(error) || defaultMessage, status };
}

export function streamFailureReader(format) {
  const readAnswer = ANSWER_READERS.get(format) ?? readChatChunk;
  let content = "";
  let thinking = "";
  let failure;

  return {
    readEvent(event) {
      const error = errorInStreamEvent(event, format);
      if (failure) return error;
      const answer = readAnswer(event);
      content += textOf(answer.content);
      thinking += textOf(answer.thinking);
      if (error) failure = failureIn(event, error, format);
      return error;
    },
    failedReply: () => failure && { content, thinking, failure },
  };
}
