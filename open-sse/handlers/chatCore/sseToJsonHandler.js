import { convertResponsesStreamToJson } from "../../transformer/streamToJsonConverter.js";
import { restoreToolNames } from "../../utils/opencodeFingerprint.js";
import { createErrorResult } from "../../utils/error.js";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";
import { ResponsesJsonIdleTimeoutError } from "../../utils/responsesJsonIdleTimeout.js";
import { FORMATS } from "../../translator/formats.js";
import { initState, translateResponse } from "../../translator/index.js";
import { openAICompletionToClaudeMessage } from "../../translator/concerns/claudeMessage.js";
import { PROVIDERS } from "../../config/providers.js";
import { buildRequestDetail, recordRequestDetail, extractRequestConfig, saveUsageStats, formatDoneLine } from "./requestDetail.js";
import { ROLE, RESPONSES_ITEM } from "../../translator/schema/index.js";
import { extractReasoningText } from "../../translator/concerns/reasoning.js";
import { responsesBodyToOpenAICompletion } from "../../translator/concerns/responsesBody.js";
import { canonicalizeUsage, formatClientUsage } from "../../utils/usageTracking.js";

// Responses-API providers (e.g. codex) may emit SSE without content-type + use Responses output shape
const isResponsesProvider = (p) => PROVIDERS[p]?.format === FORMATS.OPENAI_RESPONSES;
import { appendRequestLog } from "@/lib/usageDb.js";
import { claudeReplyFromSSE } from "./claudeReplyFromSSE.js";
import { stripAnsweredReasoning } from "./reasoning.js";

/**
 * Convert an OpenAI Chat Completions JSON body into the Responses API shape.
 * Inlined here (not imported from nonStreamingHandler.js) to avoid a circular
 * import. Mirrors openAICompletionToResponses in nonStreamingHandler.js.
 */
function extractCustomToolInput(argumentsValue) {
  const argumentsText = typeof argumentsValue === "string" ? argumentsValue : JSON.stringify(argumentsValue || {});
  try {
    const parsed = JSON.parse(argumentsText);
    if (parsed && typeof parsed === "object" && typeof parsed.input === "string") return parsed.input;
  } catch { /* raw freeform input */ }
  return argumentsText;
}

function chatCompletionToResponses(responseBody, customToolNames = null) {
  const choice = responseBody?.choices?.[0];
  if (!choice) return responseBody;

  const message = choice.message || {};
  const output = [];

  const reasoning = message.reasoning_content || message.reasoning;
  if (typeof reasoning === "string" && reasoning.length > 0) {
    output.push({
      type: RESPONSES_ITEM.REASONING,
      summary: [{ type: RESPONSES_ITEM.SUMMARY_TEXT, text: reasoning }],
    });
  }

  const text = typeof message.content === "string" ? message.content : "";
  if (text.length > 0) {
    output.push({
      type: RESPONSES_ITEM.MESSAGE,
      role: ROLE.ASSISTANT,
      content: [{ type: RESPONSES_ITEM.OUTPUT_TEXT, text, annotations: [] }],
    });
  }

  for (const tc of message.tool_calls || []) {
    const fn = tc.function || {};
    const custom = customToolNames?.has(fn.name);
    output.push({
      type: custom ? RESPONSES_ITEM.CUSTOM_TOOL_CALL : RESPONSES_ITEM.FUNCTION_CALL,
      id: `${custom ? "ctc" : "fc"}_${tc.id || ""}`,
      call_id: tc.id || "",
      name: fn.name || "",
      ...(custom
        ? { input: extractCustomToolInput(fn.arguments) }
        : { arguments: typeof fn.arguments === "string" ? fn.arguments : JSON.stringify(fn.arguments || {}) }),
    });
  }

  const usage = responseBody.usage || {};
  return {
    id: `resp_${responseBody.id || ""}`.replace(/^resp_chatcmpl-/, "resp_"),
    object: "response",
    created_at: responseBody.created || Math.floor(Date.now() / 1000),
    model: responseBody.model || "unknown",
    status: "completed",
    background: false,
    error: null,
    output,
    usage: formatClientUsage(usage, FORMATS.OPENAI_RESPONSES),
  };
}

function chatChunkReader(upstreamFormat) {
  if (upstreamFormat !== FORMATS.CLAUDE) return (chunk) => [chunk];
  const state = initState(FORMATS.OPENAI);
  return (event) => translateResponse(FORMATS.CLAUDE, FORMATS.OPENAI, event, state);
}

export function parseSSEEvents(rawSSE) {
  const events = [];
  for (const line of String(rawSSE || "").split("\n")) {
    const trimmed = line.trim();
    if (!trimmed.startsWith("data:")) continue;
    const payload = trimmed.slice(5).trim();
    if (!payload || payload === "[DONE]") continue;
    try {
      events.push(JSON.parse(payload));
    } catch { /* ignore malformed lines */ }
  }
  return events;
}

const isChatChunk = (event) => Array.isArray(event?.choices);
const isClaudeReplyEvent = (event) => event?.type === "message_start" || event?.type === "content_block_start";

export function streamedFormat(events, declaredFormat) {
  if (declaredFormat !== FORMATS.CLAUDE) return FORMATS.OPENAI;
  return events.some(isChatChunk) && !events.some(isClaudeReplyEvent) ? FORMATS.OPENAI : FORMATS.CLAUDE;
}

export function parseSSEToOpenAIResponse(events, fallbackModel, upstreamFormat = FORMATS.OPENAI) {
  const toChatChunks = chatChunkReader(upstreamFormat);
  const chunks = [];
  let streamError = null;

  for (const event of events) {
    try {
      if (event?.error) streamError = event.error;
      else chunks.push(...toChatChunks(event));
    } catch (err) {
      console.warn("[ChatCore] Skipped an unreadable stream event:", err.message);
    }
  }

  if (streamError) return { error: streamError };
  if (chunks.length === 0) return null;

  const first = chunks[0];
  const contentParts = [];
  const reasoningParts = [];
  let reasoningSignature = ""; // Kiro: needed to echo the thinking block back in history
  const toolCallMap = new Map(); // index -> { id, type, function: { name, arguments } }
  let finishReason = "stop";
  let usage = null;

  for (const chunk of chunks) {
    const choice = chunk?.choices?.[0];
    const delta = choice?.delta || {};
    if (typeof delta.content === "string" && delta.content.length > 0) contentParts.push(delta.content);
    // Vendor aliases (`reasoning`, `reasoning_details[]`) count as reasoning too:
    // without this an alias lane's thinking is silently dropped before the
    // empty-content rescue below could keep it.
    const reasoningText = extractReasoningText(delta);
    if (reasoningText.length > 0) reasoningParts.push(reasoningText);
    if (typeof delta.reasoning_signature === "string" && delta.reasoning_signature) reasoningSignature = delta.reasoning_signature;
    if (choice?.finish_reason) finishReason = choice.finish_reason;
    if (chunk?.usage && typeof chunk.usage === "object") usage = chunk.usage;

    // Accumulate tool_calls from streaming deltas
    if (Array.isArray(delta.tool_calls)) {
      for (const tc of delta.tool_calls) {
        const idx = tc.index ?? 0;
        if (!toolCallMap.has(idx)) {
          toolCallMap.set(idx, { id: tc.id || "", type: "function", function: { name: "", arguments: "" } });
        }
        const existing = toolCallMap.get(idx);
        if (tc.id) existing.id = tc.id;
        if (tc.function?.name) existing.function.name += tc.function.name;
        if (tc.function?.arguments) existing.function.arguments += tc.function.arguments;
      }
    }
  }

  const message = { role: "assistant", content: contentParts.join("") || (toolCallMap.size > 0 ? null : "") };
  if (reasoningParts.length > 0 || reasoningSignature) message.reasoning_content = reasoningParts.join("");
  if (reasoningSignature) message.reasoning_signature = reasoningSignature;
  if (toolCallMap.size > 0) {
    message.tool_calls = [...toolCallMap.entries()].sort((a, b) => a[0] - b[0]).map(([, tc]) => tc);
  }

  const result = {
    id: first.id || `chatcmpl-${Date.now()}`,
    object: "chat.completion",
    created: first.created || Math.floor(Date.now() / 1000),
    model: first.model || fallbackModel || "unknown",
    choices: [{ index: 0, message, finish_reason: finishReason }]
  };
  if (usage) result.usage = usage;
  return result;
}

function toClaudeReply(completion, events, upstreamFormat, toolNameMap) {
  if (upstreamFormat !== FORMATS.CLAUDE) return openAICompletionToClaudeMessage(completion);
  return restoreToolNames(claudeReplyFromSSE(events, completion), toolNameMap);
}

/**
 * Handle case: provider forced streaming but client wants JSON.
 * Supports both Codex/Responses API SSE and standard Chat Completions SSE.
 */
export async function handleForcedSSEToJson(options) {
  const { providerResponse, provider } = options;
  const contentType = providerResponse.headers.get("content-type") || "";
  const isSSE = contentType.includes("text/event-stream") || (contentType === "" && isResponsesProvider(provider));
  if (!isSSE) return null; // not handled here

  return readForcedSSE(options).finally(options.trackDone);
}

async function readForcedSSE({ traceAttempt, providerResponse, sourceFormat, targetFormat, provider, model, body, clientBody = body, stream, translatedBody, finalBody, requestStartTime, connectionId, apiKey, apiKeyId = null, clientRawRequest, onRequestSuccess, customToolNames, toolNameMap, appendLog, reqTag, log }) {

  const ctx = {
    provider, model, connectionId,
    request: extractRequestConfig(clientBody, stream, clientRawRequest?.regentHeaders),
    providerRequest: finalBody || translatedBody || null
  };

  // Codex/Responses API SSE path
  // Branch on the UPSTREAM format (targetFormat = format we spoke to the provider in),
  // not the client format: a Responses-API client behind a chat-native forced-streaming
  // provider still receives chat SSE chunks, which must go through the standard path.
  const isCodexResponsesApi = isResponsesProvider(provider) || targetFormat === FORMATS.OPENAI_RESPONSES;
  if (isCodexResponsesApi) {
    try {
      const jsonResponse = await convertResponsesStreamToJson(providerResponse.body);
      if (onRequestSuccess) await onRequestSuccess();

      const usage = jsonResponse.usage || {};
      appendLog({ tokens: usage, status: "200 OK" });
      saveUsageStats({ provider, model, tokens: usage, connectionId, apiKey, apiKeyId, traceId: traceAttempt?.traceId, endpoint: clientRawRequest?.endpoint, silent: true });
      if (log?.line) log.line(reqTag, "📊", formatDoneLine({ usage, latency: { total: Date.now() - requestStartTime } }));

      const canonical = canonicalizeUsage(usage);
      const completion = responsesBodyToOpenAICompletion(jsonResponse, { sourceFormat, clientBody, fallbackModel: model });
      const { content: textContent, reasoning_content: reasoningSummary } = completion.choices[0].message;
      const totalLatency = Date.now() - requestStartTime;

      recordRequestDetail(traceAttempt, buildRequestDetail({
        ...ctx,
        latency: { ttft: totalLatency, total: totalLatency },
        tokens: { prompt_tokens: canonical.prompt_tokens, completion_tokens: canonical.completion_tokens },
        providerResponse: jsonResponse,
        response: { content: textContent, thinking: reasoningSummary || null, finish_reason: completion.choices[0].finish_reason },
        status: "success"
      }, { endpoint: clientRawRequest?.endpoint || null })).catch(() => {});

      let finalResp = completion;
      if (sourceFormat === FORMATS.OPENAI_RESPONSES) {
        finalResp = jsonResponse;
      } else if (sourceFormat === FORMATS.CLAUDE) {
        finalResp = openAICompletionToClaudeMessage(completion);
      } else if (sourceFormat === FORMATS.ANTIGRAVITY || sourceFormat === FORMATS.GEMINI || sourceFormat === FORMATS.GEMINI_CLI) {
        finalResp = {
          response: {
            candidates: [{ content: { role: "model", parts: [{ text: textContent || "" }] }, finishReason: "STOP", index: 0 }],
            usageMetadata: formatClientUsage(usage, FORMATS.GEMINI),
            modelVersion: model,
            responseId: jsonResponse.id || `resp_${Date.now()}`
          }
        };
      }

      return { success: true, response: new Response(JSON.stringify(restoreToolNames(finalResp, toolNameMap)), { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }) };
    } catch (err) {
      console.error("[ChatCore] Responses API SSE→JSON failed:", err);
      if (err instanceof ResponsesJsonIdleTimeoutError) {
        appendLog({ status: `FAILED ${HTTP_STATUS.GATEWAY_TIMEOUT}` });
        return createErrorResult(HTTP_STATUS.GATEWAY_TIMEOUT, err.message);
      }
      return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Failed to convert streaming response to JSON");
    }
  }

  // Standard Chat Completions SSE path
  try {
    const sseText = await providerResponse.text();
    const events = parseSSEEvents(sseText);
    const streamFormat = streamedFormat(events, targetFormat);
    const parsed = restoreToolNames(parseSSEToOpenAIResponse(events, model, streamFormat), toolNameMap);
    if (!parsed) return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Invalid SSE response for non-streaming request");
    if (parsed.error) {
      // Structured error chunks may carry the real upstream status (e.g. the
      // Qoder executor emits status 403 for billing envelopes). Preserve it so
      // the account loop locks/falls back on the right status instead of a
      // generic 502. Anything outside 400-599 still maps to 502.
      const upstreamStatus = Number(parsed.error.status);
      const status = Number.isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus <= 599
        ? upstreamStatus
        : HTTP_STATUS.BAD_GATEWAY;
      return createErrorResult(
        status,
        parsed.error.message || "Upstream SSE stream failed"
      );
    }

    if (onRequestSuccess) await onRequestSuccess();

    const usage = parsed.usage || {};
    appendLog({ tokens: usage, status: "200 OK" });
    saveUsageStats({ provider, model, tokens: usage, connectionId, apiKey, apiKeyId, traceId: traceAttempt?.traceId, endpoint: clientRawRequest?.endpoint, silent: true });
    if (log?.line) log.line(reqTag, "📊", formatDoneLine({ usage, latency: { total: Date.now() - requestStartTime } }));

    const totalLatency = Date.now() - requestStartTime;
    recordRequestDetail(traceAttempt, buildRequestDetail({
      ...ctx,
      latency: { ttft: totalLatency, total: totalLatency },
      tokens: usage,
      providerResponse: sseText,
      response: {
        content: parsed.choices?.[0]?.message?.content || null,
        thinking: parsed.choices?.[0]?.message?.reasoning_content || null,
        finish_reason: parsed.choices?.[0]?.finish_reason || "unknown"
      },
      status: "success"
    }, { endpoint: clientRawRequest?.endpoint || null })).catch(() => {});

    // Re-attach usage explicitly. This handler already HAS the correct usage — it is
    // the same object written to the usage DB, and for a cached Claude request that DB
    // row reads cache_read_input_tokens: 11022 — yet the client was observed receiving
    // no usage field at all (verified 2026-08-04 with a fingerprinted payload matched
    // on both sides). Whatever drops it between assembly and serialisation, the client
    // must not be left unable to account for its own token spend: a caller cannot tell
    // a 90%-cached request from a cheap one without this.
    if (usage && Object.keys(usage).length > 0) parsed.usage = usage;

    // Strip answered reasoning_content (kept when it is the only output, e.g.
    // Qwen3.5 or Claude extended thinking, and for Gemini-native clients).
    if (sourceFormat !== FORMATS.CLAUDE) stripAnsweredReasoning(parsed?.choices, clientRawRequest?.endpoint);

    // A Responses-format client (e.g. Codex) forced this provider to stream,
    // but wants JSON back. parseSSEToOpenAIResponse yields a Chat Completions
    // body; convert it to the Responses `output` shape so tool_calls are not
    // lost on the non-streaming return path. Inlined (not imported from
    // nonStreamingHandler.js) to avoid a circular import: nonStreamingHandler
    // already imports parseSSEToOpenAIResponse from this module.
    const finalBody = sourceFormat === FORMATS.OPENAI_RESPONSES
      ? chatCompletionToResponses(parsed, customToolNames)
      : sourceFormat === FORMATS.CLAUDE
        ? toClaudeReply(parsed, events, streamFormat, toolNameMap)
        : (parsed.usage ? { ...parsed, usage: formatClientUsage(parsed.usage, FORMATS.OPENAI) } : parsed);

    return { success: true, response: new Response(JSON.stringify(finalBody), { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }) };
  } catch (err) {
    console.error("[ChatCore] Chat Completions SSE→JSON failed:", err);
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Failed to convert streaming response to JSON");
  }
}
