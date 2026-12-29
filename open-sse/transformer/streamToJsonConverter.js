import { RESPONSES_EVENT, RESPONSES_REPLY_END_EVENTS, RESPONSES_STATUS } from "../translator/schema/index.js";
import { RESPONSES_SECOND_FAILURE_WAIT_MS } from "../config/runtimeConfig.js";
import { readResponsesJsonChunk } from "../utils/responsesJsonIdleTimeout.js";

const ERROR_EVENT = "error";

const isFailure = (eventType, event) =>
  eventType === ERROR_EVENT
  || eventType === RESPONSES_EVENT.FAILED
  || (RESPONSES_REPLY_END_EVENTS.has(eventType) && event.response?.status === RESPONSES_STATUS.FAILED);

const isFilled = (value) => value != null && value !== "";

const fillGaps = (error, other) => ({
  ...other,
  ...Object.fromEntries(Object.entries(error).filter(([, value]) => isFilled(value))),
});

function reportedError(eventType, event) {
  const wrapped = event.response?.error ?? event.error;
  if (isFilled(wrapped)) {
    const error = typeof wrapped === "string" ? { message: wrapped } : wrapped;
    return fillGaps(error, { status: event.status, code: event.code });
  }
  return eventType === ERROR_EVENT ? { ...event, type: undefined } : null;
}

const mergeFailures = (first, second) => (first && second ? fillGaps(first, second) : first ?? second);

const hasFailed = (state) => state.status === RESPONSES_STATUS.FAILED;

const awaitsSecondFailure = (state) =>
  hasFailed(state) && !(isFilled(state.error?.code) && isFilled(state.error?.message));

/**
 * Process a single SSE message and update state accordingly.
 */
function processSSEMessage(msg, state) {
  if (!msg.trim()) return;

  const eventMatch = msg.match(/^event:\s*(.+)$/m);
  const dataMatch = msg.match(/^data:\s*(.+)$/m);
  if (!dataMatch) return;

  const dataStr = dataMatch[1].trim();
  if (dataStr === "[DONE]") return;

  let parsed;
  try { parsed = JSON.parse(dataStr) ?? {}; }
  catch { return; }
  const eventType = eventMatch?.[1].trim() || parsed.type;

  if (isFailure(eventType, parsed)) {
    state.status = RESPONSES_STATUS.FAILED;
    state.error = mergeFailures(state.error, reportedError(eventType, parsed));
  } else if (hasFailed(state)) {
    return;
  } else if (eventType === "response.created") {
    state.responseId = parsed.response?.id || state.responseId;
    state.created = parsed.response?.created_at || state.created;
  } else if (eventType === "response.output_item.done") {
    state.items.set(parsed.output_index ?? 0, parsed.item);
  } else if (RESPONSES_REPLY_END_EVENTS.has(eventType)) {
    const incomplete = eventType === RESPONSES_EVENT.INCOMPLETE || parsed.response?.status === RESPONSES_STATUS.INCOMPLETE;
    state.status = incomplete ? RESPONSES_STATUS.INCOMPLETE : RESPONSES_STATUS.COMPLETED;
    if (incomplete) state.incompleteDetails = parsed.response?.incomplete_details;
    if (parsed.response?.usage) {
      state.usage.input_tokens = parsed.response.usage.input_tokens || 0;
      state.usage.output_tokens = parsed.response.usage.output_tokens || 0;
      state.usage.total_tokens = parsed.response.usage.total_tokens || 0;
      if (parsed.response.usage.input_tokens_details && typeof parsed.response.usage.input_tokens_details === "object") {
        state.usage.input_tokens_details = parsed.response.usage.input_tokens_details;
      }
      if (parsed.response.usage.output_tokens_details && typeof parsed.response.usage.output_tokens_details === "object") {
        state.usage.output_tokens_details = parsed.response.usage.output_tokens_details;
      }
    }
  }
}

const EMPTY_RESPONSE = { input_tokens: 0, output_tokens: 0, total_tokens: 0 };

/**
 * Convert Responses API SSE stream to single JSON response
 * @param {ReadableStream} stream - SSE stream from provider
 * @returns {Promise<Object>} Final JSON response in Responses API format
 */
export async function convertResponsesStreamToJson(stream) {
  if (!stream || typeof stream.getReader !== "function") {
    return { id: `resp_${Date.now()}`, object: "response", created_at: Math.floor(Date.now() / 1000), status: "failed", output: [], usage: { ...EMPTY_RESPONSE } };
  }

  const reader = stream.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let secondFailureTimer;
  const cancel = () => void reader.cancel().catch(() => {});

  const state = {
    responseId: "",
    created: Math.floor(Date.now() / 1000),
    status: "in_progress",
    usage: { ...EMPTY_RESPONSE },
    items: new Map()
  };

  try {
    events: while (true) {
      const { done, value } = await readResponsesJsonChunk(reader);
      if (done) {
        if (buffer.trim()) processSSEMessage(buffer, state);
        break;
      }

      buffer += decoder.decode(value, { stream: true });
      const messages = buffer.split(/\r?\n\r?\n/);
      buffer = messages.pop() || "";

      for (const msg of messages) {
        processSSEMessage(msg, state);
        if (awaitsSecondFailure(state)) {
          secondFailureTimer ??= setTimeout(cancel, RESPONSES_SECOND_FAILURE_WAIT_MS);
        } else if (state.status !== "in_progress") {
          cancel();
          break events;
        }
      }
    }
  } catch (error) {
    if (!hasFailed(state)) throw error;
  } finally {
    clearTimeout(secondFailureTimer);
    reader.releaseLock();
  }

  // Build output array from accumulated items (ordered by index)
  const output = [];
  const maxIndex = state.items.size > 0 ? Math.max(...state.items.keys()) : -1;
  for (let i = 0; i <= maxIndex; i++) {
    output.push(state.items.get(i) || { type: "message", content: [], role: "assistant" });
  }

  return {
    id: state.responseId || `resp_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    object: "response",
    created_at: state.created,
    status: state.status || RESPONSES_STATUS.COMPLETED,
    ...(state.incompleteDetails && { incomplete_details: state.incompleteDetails }),
    ...(state.error && { error: state.error }),
    output,
    usage: state.usage
  };
}
