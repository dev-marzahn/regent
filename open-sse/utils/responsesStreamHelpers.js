// Helpers for OpenAI Responses API streaming termination + event framing
import { RESPONSES_EVENT, RESPONSES_REPLY_END_EVENTS, RESPONSES_STATUS } from "../translator/schema/index.js";
import { formatResponsesFailure } from "./streamHelpers.js";

export const RESPONSES_ERROR_EVENT = "error";

export const isResponsesFailure = (eventType, event) =>
  eventType === RESPONSES_ERROR_EVENT
  || eventType === RESPONSES_EVENT.FAILED
  || (RESPONSES_REPLY_END_EVENTS.has(eventType) && event.response?.status === RESPONSES_STATUS.FAILED);

// Responses API events that signal the stream has reached a terminal state
const OPENAI_RESPONSES_TERMINAL_EVENTS = new Set([
  "response.completed",
  "response.done",
  "response.failed",
  "response.incomplete",
  "error"
]);

export function getOpenAIResponsesEventName(eventName, chunk) {
  if (eventName) return eventName;
  if (chunk && typeof chunk.type === "string") return chunk.type;
  return null;
}

export function isOpenAIResponsesTerminalEvent(eventName, chunk) {
  const type = getOpenAIResponsesEventName(eventName, chunk);
  if (OPENAI_RESPONSES_TERMINAL_EVENTS.has(type)) return true;
  const status = chunk?.response?.status;
  return status === "completed" || status === "failed";
}

const sharedEncoder = new TextEncoder();

// Encoded response.failed + [DONE] payload for aborted/stalled Responses passthrough streams
export function buildAbortedResponsesTerminalBytes() {
  return sharedEncoder.encode(`${formatIncompleteOpenAIResponsesStreamFailure()}data: [DONE]\n\n`);
}

// Synthesize a response.failed event for streams that close without a terminal event
export function formatIncompleteOpenAIResponsesStreamFailure() {
  return formatResponsesFailure({
    type: "stream_error",
    code: "stream_disconnected",
    message: "stream closed before response.completed"
  });
}
