import { register } from "../index.js";
import { FORMATS } from "../formats.js";
import { toGeminiUsageMetadata } from "../concerns/usage.js";
import { GEMINI_ROLE, OPENAI_FINISH, GEMINI_FINISH } from "../schema/index.js";
import { extractReasoningText } from "../concerns/reasoning.js";
import { imageParts } from "../concerns/imageParts.js";
import { extractTextContent } from "../formats/gemini.js";
import { formatClientUsage } from "../../utils/usageTracking.js";

// Convert OpenAI SSE chunk to Antigravity SSE format
// Real Antigravity format:
//   data: {"response":{"candidates":[{"content":{"role":"model","parts":[...]}, "finishReason":"STOP"}], "usageMetadata":{...}, "modelVersion":"...", "responseId":"..."}}
// Tool calls: OpenAI sends incremental args across chunks → accumulate and emit ONCE at finish
export function openaiToAntigravityResponse(chunk, state) {
  if (!chunk) return null;

  const choice = chunk.choices?.[0];
  if (!choice) {
    if (chunk.usage) {
      state._usage = chunk.usage;
    }
    return null;
  }

  const delta = choice.delta || {};
  const finishReason = choice.finish_reason;

  // Init state
  if (!state._toolCallAccum) state._toolCallAccum = {};
  if (!state._responseId) state._responseId = chunk.id || `resp_${Date.now()}`;
  if (!state._modelVersion) state._modelVersion = chunk.model || "";

  const parts = [];

  // Thinking/reasoning → thought part (reasoning_content, plus the vendor
  // aliases `reasoning` / `reasoning_details[]` some lanes — OpenCode Free's
  // MiMo route — stream instead; same extraction the Claude/Responses
  // translators use, so an alias-only chunk is not dropped as empty)
  const reasoningText = extractReasoningText(delta);
  if (reasoningText) {
    parts.push({ thought: true, text: reasoningText });
  }

  const text = extractTextContent(delta.content);
  if (text) {
    parts.push({ text });
  }

  parts.push(...imageParts(delta.images));

  // Accumulate tool calls silently (no emit until finish)
  if (delta.tool_calls) {
    for (const tc of delta.tool_calls) {
      const idx = tc.index ?? 0;
      if (!state._toolCallAccum[idx]) {
        state._toolCallAccum[idx] = { id: "", name: "", arguments: "" };
      }
      const accum = state._toolCallAccum[idx];
      if (tc.id) accum.id = tc.id;
      if (tc.function?.name) accum.name += tc.function.name;
      if (tc.function?.arguments) accum.arguments += tc.function.arguments;
    }
    // Skip emit — wait for finish_reason
    if (parts.length === 0 && !finishReason) return null;
  }

  // On finish, emit accumulated tool calls as complete functionCall parts
  if (finishReason) {
    const indices = Object.keys(state._toolCallAccum);
    for (const idx of indices) {
      const accum = state._toolCallAccum[idx];
      let args = {};
      try { args = JSON.parse(accum.arguments); } catch { /* empty */ }
      // Restore original tool name if it was prefixed during cloaking
      const originalName = state.toolNameMap?.get(accum.name) || accum.name;
      parts.push({
        functionCall: {
          name: originalName,
          args
        }
      });
    }
  }

  // Skip empty non-finish chunks
  if (parts.length === 0 && !finishReason) return null;

  // Ensure at least empty text part on finish with no content
  if (parts.length === 0 && finishReason) {
    parts.push({ text: "" });
  }

  // Build candidate
  const candidate = { content: { role: GEMINI_ROLE.MODEL, parts } };

  // Finish reason mapping
  if (finishReason) {
    const reasonMap = {
      [OPENAI_FINISH.STOP]: GEMINI_FINISH.STOP,
      [OPENAI_FINISH.LENGTH]: GEMINI_FINISH.MAX_TOKENS,
      [OPENAI_FINISH.TOOL_CALLS]: GEMINI_FINISH.STOP,
      [OPENAI_FINISH.CONTENT_FILTER]: GEMINI_FINISH.SAFETY
    };
    candidate.finishReason = reasonMap[finishReason] || GEMINI_FINISH.STOP;
  }

  // Build response
  const response = {
    candidates: [candidate],
    modelVersion: state._modelVersion,
    responseId: state._responseId
  };

  // Usage metadata
  const usage = chunk.usage || state._usage;
  if (usage) {
    response.usageMetadata = toGeminiUsageMetadata(usage);
  }

  return { response };
}

function wholeToolCallDelta(call, index) {
  const args = call?.function?.arguments;
  const argumentsText = typeof args === "string" ? args : JSON.stringify(args ?? {});
  return { index, function: { name: call?.function?.name, arguments: argumentsText } };
}

export function openAICompletionToAntigravity(completion) {
  const choice = completion?.choices?.[0];
  if (!choice) return completion;
  const { tool_calls: calls, ...message } = choice.message ?? {};
  const delta = { ...message, tool_calls: Array.isArray(calls) ? calls.map(wholeToolCallDelta) : [] };
  const onlyChunk = {
    ...completion,
    usage: formatClientUsage(completion.usage, FORMATS.OPENAI),
    choices: [{ delta, finish_reason: choice.finish_reason || OPENAI_FINISH.STOP }],
  };
  return openaiToAntigravityResponse(onlyChunk, {});
}

// Register
register(FORMATS.OPENAI, FORMATS.ANTIGRAVITY, null, openaiToAntigravityResponse);
