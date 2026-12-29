/**
 * Translator: OpenAI Chat Completions → OpenAI Responses API (response)
 * Converts streaming chunks from Chat Completions to Responses API events
 */
import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { buildChunk } from "../concerns/chunk.js";
import { buildUsage, reportedTokenCount } from "../concerns/usage.js";
import { customToolInput } from "../../utils/customTools.js";
import { fallbackToolCallId } from "../concerns/toolCall.js";
import { isWholeBeforeError } from "../concerns/callArguments.js";
import { responsesToOpenAIFinish } from "../concerns/finishReason.js";
import { reasoningDelta, extractReasoningText } from "../concerns/reasoning.js";
import { formatReasoningSummaryDelta } from "../concerns/reasoningSummaryParts.js";
import { leftOutImagesText } from "../concerns/leftOutImages.cjs";
import {
  ROLE, OPENAI_BLOCK, RESPONSES_ITEM, OPENAI_FINISH, MODEL_FALLBACK, RESPONSES_EVENT,
  RESPONSES_REPLY_END_EVENTS, RESPONSES_STATUS, RESPONSES_INCOMPLETE_REASON,
} from "../schema/index.js";
import { RESPONSES_PART_STREAM } from "../schema/streamEvents.js";

/**
 * Translate OpenAI chunk to Responses API events
 * @returns {Array} Array of events with { event, data } structure
 */
// Upstream Chat Completions usage -> Responses API usage shape.
// Without this, /v1/responses never reports usage: Responses clients (Codex CLI)
// keep their "context used" gauge pinned at 0 and never auto-compact, so a long
// session grows until the upstream context limit rejects it (9router issue #3432).
//
// Note this is stored under state.responsesUsage, NOT state.usage: state.usage is
// owned by the stream layer, which fills it with normalizeUsage()-shaped counts
// (prompt_tokens/prompt_tokens_details) and hands it to finalizeStream() for
// logging and cost accounting. Overwriting it with this shape silently drops
// cached/reasoning tokens from those stats.
function toResponsesUsage(usage) {
  if (!usage || typeof usage !== "object") return null;

  const inputTokens = [usage.input_tokens, usage.prompt_tokens].find(Number.isInteger);
  const outputTokens = [usage.output_tokens, usage.completion_tokens].find(Number.isInteger);
  // Some upstreams attach zeroed placeholders to every chunk. Wait for real counts
  // so response.completed cannot freeze the placeholder before the usage trailer.
  if (inputTokens === undefined || outputTokens === undefined || inputTokens + outputTokens <= 0) {
    return null;
  }
  const responseUsage = {
    input_tokens: inputTokens,
    output_tokens: outputTokens,
    total_tokens: inputTokens + outputTokens
  };
  const cachedTokens = [usage.input_tokens_details?.cached_tokens, usage.prompt_tokens_details?.cached_tokens].find(Number.isInteger);
  const reasoningTokens = reportedTokenCount(usage.output_tokens_details?.reasoning_tokens) ?? reportedTokenCount(usage.completion_tokens_details?.reasoning_tokens);
  if (Number.isInteger(cachedTokens)) responseUsage.input_tokens_details = { cached_tokens: cachedTokens };
  if (reasoningTokens !== undefined) responseUsage.output_tokens_details = { reasoning_tokens: reasoningTokens };

  return responseUsage;
}

export function openaiToOpenAIResponsesResponse(chunk, state) {
  if (!chunk) {
    return flushEvents(state);
  }

  // Capture usage before the choices guard: OpenAI may send it in a trailer
  // whose choices array is empty.
  const responseUsage = toResponsesUsage(chunk.usage);
  if (responseUsage) state.responsesUsage = responseUsage;

  if (!chunk.choices?.length) {
    return state.completionPending && state.responsesUsage ? flushEvents(state) : [];
  }

  const { events, emit } = eventCollector(state);

  const choice = chunk.choices[0];
  const delta = choice.delta || {};

  // Emit initial events
  if (!state.started) {
    state.started = true;
    state.responseId = chunk.id ? `resp_${chunk.id}` : state.responseId;
    
    emit("response.created", {
      type: "response.created",
      response: {
        id: state.responseId,
        object: "response",
        created_at: state.created,
        status: "in_progress",
        background: false,
        error: null,
        output: []
      }
    });

    emit("response.in_progress", {
      type: "response.in_progress",
      response: {
        id: state.responseId,
        object: "response",
        created_at: state.created,
        status: "in_progress"
      }
    });
  }

  // Handle reasoning across vendor shapes (reasoning_content / reasoning / reasoning_details)
  const reasoningText = extractReasoningText(delta);
  if (reasoningText) emitReasoningDelta(state, emit, reasoningText);

  // Handle text content
  if (delta.content) {
    let content = delta.content;

    if (content.includes("<think>")) {
      state.inThinking = true;
      content = content.replace("<think>", "");
    }

    if (content.includes("</think>")) {
      const parts = content.split("</think>");
      const thinkPart = parts[0];
      const textPart = parts.slice(1).join("</think>");
      if (thinkPart) emitReasoningDelta(state, emit, thinkPart);
      closeReasoning(state, emit);
      state.inThinking = false;
      content = textPart;
    }

    if (content) {
      if (state.inThinking) emitReasoningDelta(state, emit, content);
      else emitMessageText(state, emit, RESPONSES_ITEM.OUTPUT_TEXT, content);
    }
  }

  const imagesText = leftOutImagesText(delta.images);
  if (imagesText) emitMessageText(state, emit, RESPONSES_ITEM.OUTPUT_TEXT, imagesText);

  if (delta.refusal && typeof delta.refusal === "string") {
    emitMessageText(state, emit, RESPONSES_ITEM.REFUSAL, delta.refusal);
  }

  // Handle tool_calls (empty array is truthy; require a real call)
  if (delta.tool_calls && delta.tool_calls.length) {
    closeReasoning(state, emit);
    closeMessage(state, emit);
    for (const tc of delta.tool_calls) {
      emitToolCall(state, emit, tc);
    }
  }

  // Handle finish_reason
  if (choice.finish_reason) {
    state.finishReason = choice.finish_reason;
    closeMessage(state, emit);
    closeReasoning(state, emit);
    for (const i in state.funcCallIds) closeToolCall(state, emit, i);
    // Upstreams report usage either on the finish chunk itself or on a trailing chunk
    // whose `choices` array is empty (OpenAI does the latter). Emitting
    // response.completed here would freeze the payload before that trailing chunk is
    // parsed, so when usage is not known yet we leave completion to flushEvents(),
    // which runs once the upstream stream ends and by then has seen every chunk.
    //
    // That only holds on the direct openai:openai-responses route. When this converter
    // runs as the second hop of a pivot (Claude/Gemini/Kiro upstream), translateResponse()
    // drops the terminal null chunk before reaching us — the first hop returns null for
    // it, leaving nothing to iterate — so flushEvents() is never called and deferring
    // would swallow the terminal event entirely. Keep the old behaviour there.
    const flushReachesUs = state.targetFormat === FORMATS.OPENAI;
    if (state.responsesUsage || !flushReachesUs) sendFinalResponse(state, emit);
    else state.completionPending = true;
  }

  return events;
}

// Helper functions
function eventCollector(state) {
  const events = [];
  const emit = (event, data) => {
    data.sequence_number = ++state.seq;
    events.push({ event, data });
  };
  return { events, emit };
}

function openItem(state, idPrefix) {
  const outputIndex = state.nextOutputIndex++;
  return { id: `${idPrefix}_${state.responseId}_${outputIndex}`, outputIndex };
}

function openReasoning(state, emit) {
  closeMessage(state, emit);
  state.currentReasoning = { ...openItem(state, "rs"), text: "" };
  const { id, outputIndex } = state.currentReasoning;

  emit("response.output_item.added", {
    type: "response.output_item.added",
    output_index: outputIndex,
    item: { id, type: RESPONSES_ITEM.REASONING, summary: [] }
  });

  emit("response.reasoning_summary_part.added", {
    type: "response.reasoning_summary_part.added",
    item_id: id,
    output_index: outputIndex,
    summary_index: 0,
    part: { type: RESPONSES_ITEM.SUMMARY_TEXT, text: "" }
  });
}

function emitReasoningDelta(state, emit, text) {
  if (!state.currentReasoning) openReasoning(state, emit);
  state.currentReasoning.text += text;
  emit("response.reasoning_summary_text.delta", {
    type: "response.reasoning_summary_text.delta",
    item_id: state.currentReasoning.id,
    output_index: state.currentReasoning.outputIndex,
    summary_index: 0,
    delta: text
  });
}

function closeReasoning(state, emit) {
  if (!state.currentReasoning) return;
  const { id, outputIndex, text } = state.currentReasoning;
  state.currentReasoning = null;

  emit("response.reasoning_summary_text.done", {
    type: "response.reasoning_summary_text.done",
    item_id: id,
    output_index: outputIndex,
    summary_index: 0,
    text
  });

  emit("response.reasoning_summary_part.done", {
    type: "response.reasoning_summary_part.done",
    item_id: id,
    output_index: outputIndex,
    summary_index: 0,
    part: { type: RESPONSES_ITEM.SUMMARY_TEXT, text }
  });

  completeItem(state, emit, outputIndex, {
    id,
    type: RESPONSES_ITEM.REASONING,
    summary: [{ type: RESPONSES_ITEM.SUMMARY_TEXT, text }]
  });
}

function openMessage(state, emit) {
  closeReasoning(state, emit);
  state.currentMessage = { ...openItem(state, "msg"), content: [] };
  const { id, outputIndex } = state.currentMessage;

  emit("response.output_item.added", {
    type: "response.output_item.added",
    output_index: outputIndex,
    item: { id, type: RESPONSES_ITEM.MESSAGE, content: [], role: ROLE.ASSISTANT }
  });
}

function emptyPart(partType) {
  const { textField, listFields } = RESPONSES_PART_STREAM.get(partType);
  const emptyLists = Object.fromEntries(listFields.map((field) => [field, []]));
  return { type: partType, ...emptyLists, [textField]: "" };
}

function emitPartEvent({ id, outputIndex, content }, emit, type, data) {
  emit(type, { type, item_id: id, output_index: outputIndex, content_index: content.length - 1, ...data });
}

function openPart(state, emit, partType) {
  if (!state.currentMessage) openMessage(state, emit);
  closePart(state.currentMessage, emit);
  state.currentMessage.content.push(emptyPart(partType));
  emitPartEvent(state.currentMessage, emit, "response.content_part.added", { part: emptyPart(partType) });
}

function closePart(message, emit) {
  const part = message.content.at(-1);
  if (!part) return;
  const { textField, doneEvent } = RESPONSES_PART_STREAM.get(part.type);
  emitPartEvent(message, emit, doneEvent, { [textField]: part[textField], logprobs: part.logprobs });
  emitPartEvent(message, emit, "response.content_part.done", { part });
}

function emitMessageText(state, emit, partType, text) {
  if (state.currentMessage?.content.at(-1).type !== partType) openPart(state, emit, partType);
  const part = state.currentMessage.content.at(-1);
  const { textField, deltaEvent } = RESPONSES_PART_STREAM.get(partType);
  part[textField] += text;
  emitPartEvent(state.currentMessage, emit, deltaEvent, { delta: text, logprobs: part.logprobs });
}

function closeMessage(state, emit) {
  if (!state.currentMessage) return;
  const { id, outputIndex, content } = state.currentMessage;
  closePart(state.currentMessage, emit);
  state.currentMessage = null;

  completeItem(state, emit, outputIndex, {
    id,
    type: RESPONSES_ITEM.MESSAGE,
    content,
    role: ROLE.ASSISTANT
  });
}

function completeItem(state, emit, outputIndex, item) {
  emit("response.output_item.done", {
    type: "response.output_item.done",
    output_index: outputIndex,
    item
  });
  state.completedOutputItems ??= new Map();
  state.completedOutputItems.set(outputIndex, item);
}

function isCustomTool(state, name) {
  return !!name && state.customToolNames?.has(name);
}

function toolOutputIndex(state, tcIdx) {
  return (state.funcOutputIndexes[tcIdx] ??= state.nextOutputIndex++);
}

function emitToolCall(state, emit, tc) {
  const tcIdx = tc.index ?? 0;
  const newCallId = tc.id;
  const funcName = tc.function?.name;

  if (funcName) state.funcNames[tcIdx] = funcName;
  if (newCallId) state.funcCallIds[tcIdx] = newCallId;

  // Some compatible providers split the call id and function name across
  // chunks. Wait for both before deciding whether this is a custom tool;
  // otherwise an `exec` call can be irreversibly announced as function_call.
  const callId = state.funcCallIds[tcIdx];
  if (!state.funcItemAdded[tcIdx] && callId && state.funcNames[tcIdx]) {
    state.funcItemAdded[tcIdx] = true;
    const custom = isCustomTool(state, state.funcNames[tcIdx]);

    emit("response.output_item.added", {
      type: "response.output_item.added",
      output_index: toolOutputIndex(state, tcIdx),
      item: {
        id: `${custom ? "ctc" : "fc"}_${callId}`,
        type: custom ? RESPONSES_ITEM.CUSTOM_TOOL_CALL : RESPONSES_ITEM.FUNCTION_CALL,
        ...(custom ? { input: "" } : { arguments: "" }),
        call_id: callId,
        name: state.funcNames[tcIdx] || ""
      }
    });
  }

  if (!state.funcArgsBuf[tcIdx]) state.funcArgsBuf[tcIdx] = "";

  if (tc.function?.arguments) {
    const refCallId = state.funcCallIds[tcIdx] || newCallId;
    if (state.funcItemAdded[tcIdx] && refCallId && !isCustomTool(state, state.funcNames[tcIdx])) {
      emit("response.function_call_arguments.delta", {
        type: "response.function_call_arguments.delta",
        item_id: `fc_${refCallId}`,
        output_index: toolOutputIndex(state, tcIdx),
        delta: tc.function.arguments
      });
    }
    // Custom input is emitted once at close, after the Chat JSON wrapper can be
    // parsed and unwrapped. Streaming the raw JSON fragments would expose
    // {"input":"..."} instead of the freeform program Codex expects.
    state.funcArgsBuf[tcIdx] += tc.function.arguments;
  }
}

function closeToolCall(state, emit, idx) {
  const callId = state.funcCallIds[idx];
  if (callId && !state.funcItemDone[idx]) {
    const args = state.funcArgsBuf[idx] || "{}";
    const outputIndex = toolOutputIndex(state, idx);
    const custom = isCustomTool(state, state.funcNames[idx]);

    if (custom) {
      const input = customToolInput(args);
      emit("response.custom_tool_call_input.delta", {
        type: "response.custom_tool_call_input.delta",
        item_id: `ctc_${callId}`,
        output_index: outputIndex,
        delta: input
      });
      emit("response.custom_tool_call_input.done", {
        type: "response.custom_tool_call_input.done",
        item_id: `ctc_${callId}`,
        output_index: outputIndex,
        input
      });
    } else {
      emit("response.function_call_arguments.done", {
        type: "response.function_call_arguments.done",
        item_id: `fc_${callId}`,
        output_index: outputIndex,
        arguments: args
      });
    }

    completeItem(state, emit, outputIndex, {
      id: `${custom ? "ctc" : "fc"}_${callId}`,
      type: custom ? RESPONSES_ITEM.CUSTOM_TOOL_CALL : RESPONSES_ITEM.FUNCTION_CALL,
      ...(custom ? { input: customToolInput(args) } : { arguments: args }),
      call_id: callId,
      name: state.funcNames[idx] || ""
    });

    state.funcItemDone[idx] = true;
  }
}

// response.completed carries the finished Response object, so response.output has
// to repeat the items already delivered in response.output_item.done. Clients that
// build their final result from the terminal event (GitHub Copilot CLI, the OpenAI
// SDK "final response" helpers) otherwise treat the turn as empty even though the
// text was streamed - see issue #4307.
//
// Keyed by output_index so a repeated close overwrites rather than duplicating the
// item, and ordered by output_index so response.output matches the order the items
// were emitted in. Lazily created because stream.js can hand us a state it built
// itself rather than one from initState().
function collectCompletedOutputItems(state) {
  const recorded = state.completedOutputItems;
  if (!(recorded instanceof Map) || recorded.size === 0) return [];
  return [...recorded.entries()]
    .sort((left, right) => left[0] - right[0])
    .map(([, item]) => item);
}

const COMPLETED_ENDING = {
  type: RESPONSES_EVENT.COMPLETED,
  outcome: { status: RESPONSES_STATUS.COMPLETED }
};
const CUT_OFF_ENDING = {
  type: RESPONSES_EVENT.INCOMPLETE,
  outcome: {
    status: RESPONSES_STATUS.INCOMPLETE,
    incomplete_details: { reason: RESPONSES_INCOMPLETE_REASON.MAX_OUTPUT_TOKENS }
  }
};

function sendFinalResponse(state, emit) {
  if (state.completedSent) return;
  state.completedSent = true;
  const { type, outcome } = state.finishReason === OPENAI_FINISH.LENGTH ? CUT_OFF_ENDING : COMPLETED_ENDING;
  emit(type, {
    type,
    response: {
      id: state.responseId,
      object: "response",
      created_at: state.created,
      ...outcome,
      background: false,
      error: null,
      output: collectCompletedOutputItems(state),
      ...(state.responsesUsage ? { usage: state.responsesUsage } : {})
    }
  });
}

function flushEvents(state) {
  if (state.completedSent) return [];
  const { events, emit } = eventCollector(state);

  closeMessage(state, emit);
  closeReasoning(state, emit);
  for (const i in state.funcCallIds) closeToolCall(state, emit, i);
  sendFinalResponse(state, emit);

  return events;
}

function responsesCallsBeforeError(state) {
  const { events, emit } = eventCollector(state);
  for (const i in state.funcCallIds) {
    if (isWholeBeforeError(state.funcArgsBuf[i])) closeToolCall(state, emit, i);
  }
  return events;
}

// currentToolCallId is intentionally sticky for the current turn so flush/completion
  // can still finalize as tool_calls even if the tool call was emitted before stream end.
function computeFinishReason(state, response) {
  return responsesToOpenAIFinish(response, state.toolCallIndex > 0 || !!state.currentToolCallId);
}

/**
 * Translate OpenAI Responses API chunk to OpenAI Chat Completions format
 * This is for when Codex returns data and we need to send it to an OpenAI-compatible client
 */
export function openaiResponsesToOpenAIResponse(chunk, state) {
  if (!chunk) {
    // Flush: send final chunk with finish_reason
    if (state.finishReasonSent || !state.started) return null;

    const finishReason = computeFinishReason(state, { status: RESPONSES_STATUS.COMPLETED });

    state.finishReasonSent = true;
    state.finishReason = finishReason;

    const finalChunk = buildChunk(
      { id: state.chatId || `chatcmpl-${Date.now()}`, created: state.created || Math.floor(Date.now() / 1000), model: state.model || MODEL_FALLBACK },
      {},
      finishReason
    );

    if (state.usage && typeof state.usage === "object") {
      finalChunk.usage = state.usage;
    }

    return finalChunk;
  }

  // Handle different event types from Responses API
  const eventType = chunk.type || chunk.event;
  const data = chunk.data || chunk;

  // Initialize state
  if (!state.started) {
    state.started = true;
    state.chatId = `chatcmpl-${Date.now()}`;
    state.created = Math.floor(Date.now() / 1000);
    state.toolCallIndex = 0;
    state.currentToolCallId = null;
    // item_id → chat tool_calls index. Deltas carry item_id; keying on it (not
    // stream position) keeps parallel calls separate when upstream emits all
    // output_item.added events before any done/delta. Lazily created so callers
    // that build their own state object (stream.js) need no changes.
    state.respToolChatIndex ??= new Map();
    // Indices that already received argument deltas (guards done-with-args).
    state.respToolArgsEmitted ??= new Set();
  }

  // Text content delta
  if (eventType === "response.output_text.delta") {
    const delta = data.delta || "";
    if (!delta) return null;

    return buildChunk(
      { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
      { content: delta }
    );
  }

  if (eventType === RESPONSES_EVENT.REFUSAL_DELTA) {
    if (!data.delta || typeof data.delta !== "string") return null;
    return buildChunk(
      { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
      { refusal: data.delta }
    );
  }

  // Text content done (ignore, we handle via delta)
  if (eventType === "response.output_text.done") {
    return null;
  }

  // Function call started (standard function_call or custom_tool_call).
  // Index is assigned here (not on done): attributing deltas by stream position
  // merges parallel calls into index 0 whenever upstream emits all addeds
  // before dones — the client then concatenates N JSON payloads into one
  // tool input and fails validation. The server item id is the correlator.
  if (eventType === "response.output_item.added" && (data.item?.type === RESPONSES_ITEM.FUNCTION_CALL || data.item?.type === "custom_tool_call")) {
    const item = data.item;
    state.currentToolCallId = item.call_id || fallbackToolCallId();
    state.respToolChatIndex ??= new Map();
    const key = item.id || data.item_id || state.currentToolCallId;
    let idx;
    if (key && state.respToolChatIndex.has(key)) {
      idx = state.respToolChatIndex.get(key); // duplicate added (retry) — reuse
    } else {
      idx = state.toolCallIndex++;
      if (key) state.respToolChatIndex.set(key, idx);
    }

    return buildChunk(
      { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
      {
        tool_calls: [{
          index: idx,
          id: state.currentToolCallId,
          type: OPENAI_BLOCK.FUNCTION,
          function: { name: item.name || "", arguments: "" }
        }]
      }
    );
  }

  // Function call arguments delta (standard or custom_tool_call variant).
  // Routed by item_id so interleaved parallel fragments stay on their own call.
  if (eventType === "response.function_call_arguments.delta" || eventType === "response.custom_tool_call_input.delta") {
    const argsDelta = data.delta || "";
    if (!argsDelta) return null;

    const known = data.item_id ? state.respToolChatIndex?.get(data.item_id) : undefined;
    const idx = known ?? Math.max(0, (state.toolCallIndex || 1) - 1);
    state.respToolArgsEmitted ??= new Set();
    state.respToolArgsEmitted.add(idx);
    return buildChunk(
      { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
      { tool_calls: [{ index: idx, function: { arguments: argsDelta } }] }
    );
  }

  // Function call done (standard or custom_tool_call variant).
  // Index was assigned at added-time; nothing to advance. Some upstreams send
  // complete arguments only here (no deltas) — emit them once in that case.
  if (eventType === "response.output_item.done" && (data.item?.type === RESPONSES_ITEM.FUNCTION_CALL || data.item?.type === "custom_tool_call")) {
    const key = data.item?.id || data.item_id;
    const idx = (key && state.respToolChatIndex?.get(key)) ?? Math.max(0, (state.toolCallIndex || 1) - 1);
    const fullArgs = data.item?.arguments;
    if (typeof fullArgs === "string" && fullArgs) {
      state.respToolArgsEmitted ??= new Set();
      if (!state.respToolArgsEmitted.has(idx)) {
        state.respToolArgsEmitted.add(idx);
        return buildChunk(
          { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
          { tool_calls: [{ index: idx, function: { arguments: fullArgs } }] }
        );
      }
    }
    return null;
  }

  if (RESPONSES_REPLY_END_EVENTS.has(eventType)) {
    const wasCutOff = eventType === RESPONSES_EVENT.INCOMPLETE;
    const responseUsage = data.response?.usage;
    if (responseUsage && typeof responseUsage === "object") {
      const inputTokens = responseUsage.input_tokens || responseUsage.prompt_tokens || 0;
      const outputTokens = responseUsage.output_tokens || responseUsage.completion_tokens || 0;
      // OpenAI Responses API: input_tokens already includes cached_tokens
      // Cache info is in input_tokens_details.cached_tokens
      const cacheReadTokens = responseUsage.input_tokens_details?.cached_tokens || responseUsage.cache_read_input_tokens || 0;
      
      state.usage = buildUsage({
        promptTokens: inputTokens,
        completionTokens: outputTokens,
        totalTokens: inputTokens + outputTokens,
        cachedTokens: cacheReadTokens,
        reasoningTokens: reportedTokenCount(responseUsage.output_tokens_details?.reasoning_tokens),
      });
    }
    
    if (!state.finishReasonSent) {
      const finishReason = computeFinishReason(state, {
        status: wasCutOff ? RESPONSES_STATUS.INCOMPLETE : RESPONSES_STATUS.COMPLETED,
        incomplete_details: data.response?.incomplete_details,
      });

      state.finishReasonSent = true;
      state.finishReason = finishReason; // Mark for usage injection in stream.js
      
      const finalChunk = buildChunk(
        { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
        {},
        finishReason
      );

      // Include usage in final chunk if available
      if (state.usage && typeof state.usage === "object") {
        finalChunk.usage = state.usage;
      }
      
      return finalChunk;
    }
    return null;
  }

  // Error events from Responses API (e.g. model_not_found)
  if (eventType === "error" || eventType === "response.failed") {
    // Avoid emitting duplicate errors (error + response.failed arrive back-to-back)
    if (state.finishReasonSent) return null;

    const error = data.error || data.response?.error;
    if (error) {
      state.error = error;
      state.finishReasonSent = true;

      // Surface the error as an OpenAI-compatible error chunk
      return buildChunk(
        { id: state.chatId || `chatcmpl-${Date.now()}`, created: state.created || Math.floor(Date.now() / 1000), model: state.model || MODEL_FALLBACK },
        { content: `[Error] ${error.message || JSON.stringify(error)}` },
        OPENAI_FINISH.STOP
      );
    }
    return null;
  }

  // Reasoning summary delta → emit as reasoning_content for client thinking display
  if (eventType === RESPONSES_EVENT.REASONING_SUMMARY_TEXT_DELTA) {
    const delta = formatReasoningSummaryDelta(data, state);
    if (!delta) return null;
    return buildChunk(
      { id: state.chatId, created: state.created, model: state.model || MODEL_FALLBACK },
      reasoningDelta(delta)
    );
  }

  // Ignore other events
  return null;
}

// Register both directions
register(FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, null, openaiToOpenAIResponsesResponse, responsesCallsBeforeError);
register(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, null, openaiResponsesToOpenAIResponse);
