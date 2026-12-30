import { inspect } from "node:util";
import { convertResponsesStreamToJson } from "../../transformer/streamToJsonConverter.js";
import { restoreToolNames } from "../../utils/opencodeFingerprint.js";
import { restoreCustomToolCalls } from "../../utils/customTools.js";
import { createErrorResult } from "../../utils/error.js";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";
import { ResponsesJsonIdleTimeoutError } from "../../utils/responsesJsonIdleTimeout.js";
import { FORMATS } from "../../translator/formats.js";
import { PROVIDERS } from "../../config/providers.js";
import { buildRequestDetail, recordRequestDetail, extractRequestConfig, saveUsageStats, formatDoneLine } from "./requestDetail.js";
import { extractReasoningText } from "../../translator/concerns/reasoning.js";
import { canonicalizeUsage, formatClientUsage } from "../../utils/usageTracking.js";

// Responses-API providers (e.g. codex) may emit SSE without content-type + use Responses output shape
const isResponsesProvider = (p) => PROVIDERS[p]?.format === FORMATS.OPENAI_RESPONSES;
import { appendRequestLog } from "@/lib/usageDb.js";
import { claudeReplyFromSSE } from "./claudeReplyFromSSE.js";
import { clientReadsImages } from "./clientEndpoint.js";
import { chatReplyForClient, chatReplyFromResponses } from "./clientReply.js";
import { eventInLine } from "../../utils/eventLine.js";
import { errorIn } from "../../utils/errorInReply.js";
import { parseResponsesFailure, upstreamErrorMessage, upstreamErrorStatus } from "../../utils/providerError.js";
import { RESPONSES_STATUS } from "../../translator/schema/index.js";
import { errorToSave } from "../../utils/sealedEndpoint.js";
import { stripAnsweredReasoning } from "./reasoning.js";
import { redactStreamErrors } from "./replyErrors.js";
import { chatChunkReader, streamedFormat } from "./unaskedStream.js";

export function parseSSEEvents(rawSSE) {
  return String(rawSSE || "")
    .split("\n")
    .map(eventInLine)
    .filter((event) => event !== undefined);
}

export function failureFromStreamError(error) {
  const hasMessage = typeof error === "string" || Boolean(error.message);
  return {
    status: upstreamErrorStatus(error.status),
    message: hasMessage ? upstreamErrorMessage(error) : "Upstream SSE stream failed",
  };
}

export function parseSSEToOpenAIResponse(events, fallbackModel, upstreamFormat, options) {
  const error = events.map((event) => errorIn(event)).findLast(Boolean);
  return error ? { error } : completionFromEvents(events, fallbackModel, upstreamFormat, options);
}

export function completionFromEvents(events, fallbackModel, upstreamFormat = FORMATS.OPENAI, { keepImages = false } = {}) {
  const toChatChunks = chatChunkReader(upstreamFormat, fallbackModel, keepImages);
  const chunks = [];

  for (const event of events) {
    try {
      chunks.push(...toChatChunks(event));
    } catch (err) {
      console.warn("[ChatCore] Skipped an unreadable stream event:", err.name);
    }
  }

  if (chunks.length === 0) return null;

  const first = chunks[0];
  const contentParts = [];
  const reasoningParts = [];
  let reasoningSignature = ""; // Kiro: needed to echo the thinking block back in history
  let refusal = "";
  const images = [];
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
    if (typeof delta.refusal === "string") refusal += delta.refusal;
    if (Array.isArray(delta.images)) images.push(...delta.images);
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
  if (refusal) message.refusal = refusal;
  if (images.length > 0) message.images = images;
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

async function readForcedSSE({ traceAttempt, credentials, providerResponse, sourceFormat, targetFormat, provider, model, body, clientBody = body, stream, translatedBody, finalBody, requestStartTime, connectionId, apiKey, apiKeyId = null, clientRawRequest, onRequestSuccess, redact, failAttempt, customToolNames, toolNameMap, appendLog, reqTag, log }) {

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
      if (jsonResponse.status === RESPONSES_STATUS.FAILED) return await failAttempt(parseResponsesFailure(jsonResponse.error));
      if (onRequestSuccess) await onRequestSuccess();

      const usage = jsonResponse.usage || {};
      appendLog({ tokens: usage, status: "200 OK" });
      saveUsageStats({ provider, model, tokens: usage, connectionId, apiKey, apiKeyId, traceId: traceAttempt?.traceId, endpoint: clientRawRequest?.endpoint, silent: true });
      if (log?.line) log.line(reqTag, "📊", formatDoneLine({ usage, latency: { total: Date.now() - requestStartTime } }));

      const canonical = canonicalizeUsage(usage);
      const completion = chatReplyFromResponses(jsonResponse, { sourceFormat, endpoint: clientRawRequest?.endpoint, clientBody, fallbackModel: model });
      const { content: textContent, reasoning_content: reasoningSummary } = completion.choices[0].message;
      const totalLatency = Date.now() - requestStartTime;

      recordRequestDetail(traceAttempt, credentials, buildRequestDetail({
        ...ctx,
        latency: { ttft: totalLatency, total: totalLatency },
        tokens: { prompt_tokens: canonical.prompt_tokens, completion_tokens: canonical.completion_tokens },
        providerResponse: jsonResponse,
        response: { content: textContent, thinking: reasoningSummary || null, finish_reason: completion.choices[0].finish_reason },
        status: "success"
      }, { endpoint: clientRawRequest?.endpoint || null })).catch(() => {});

      const reply = sourceFormat === FORMATS.OPENAI_RESPONSES
        ? restoreCustomToolCalls(restoreToolNames({ ...jsonResponse, usage: formatClientUsage(usage, sourceFormat) }, toolNameMap), customToolNames)
        : chatReplyForClient(restoreToolNames(completion, toolNameMap), { sourceFormat, customToolNames });
      return { success: true, response: new Response(JSON.stringify(reply), { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }) };
    } catch (err) {
      console.error("[ChatCore] Responses API SSE→JSON failed:", errorToSave(credentials, redact(inspect(err))));
      if (err instanceof ResponsesJsonIdleTimeoutError) {
        appendLog({ status: `FAILED ${HTTP_STATUS.GATEWAY_TIMEOUT}` });
        return createErrorResult(HTTP_STATUS.GATEWAY_TIMEOUT, err.message);
      }
      return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Failed to convert streaming response to JSON");
    }
  }

  // Standard Chat Completions SSE path
  try {
    const sseText = redactStreamErrors(await providerResponse.text(), redact);
    const events = parseSSEEvents(sseText);
    const streamFormat = streamedFormat(events, targetFormat);
    const keepImages = clientReadsImages(sourceFormat, clientRawRequest?.endpoint);
    const parsed = restoreToolNames(parseSSEToOpenAIResponse(events, model, streamFormat, { keepImages }), toolNameMap);
    if (!parsed) return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Invalid SSE response for non-streaming request");
    if (parsed.error) {
      const { status, message } = failureFromStreamError(parsed.error);
      return createErrorResult(status, message);
    }

    if (onRequestSuccess) await onRequestSuccess();

    const usage = parsed.usage || {};
    appendLog({ tokens: usage, status: "200 OK" });
    saveUsageStats({ provider, model, tokens: usage, connectionId, apiKey, apiKeyId, traceId: traceAttempt?.traceId, endpoint: clientRawRequest?.endpoint, silent: true });
    if (log?.line) log.line(reqTag, "📊", formatDoneLine({ usage, latency: { total: Date.now() - requestStartTime } }));

    const totalLatency = Date.now() - requestStartTime;
    recordRequestDetail(traceAttempt, credentials, buildRequestDetail({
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

    stripAnsweredReasoning(parsed.choices, { sourceFormat, endpoint: clientRawRequest?.endpoint });

    const isClaudeThroughout = streamFormat === FORMATS.CLAUDE && sourceFormat === FORMATS.CLAUDE;
    const finalBody = isClaudeThroughout
      ? restoreToolNames(claudeReplyFromSSE(events, parsed), toolNameMap)
      : chatReplyForClient(parsed, { sourceFormat, customToolNames });
    const isChatReply = Boolean(finalBody.choices);
    if (isChatReply) finalBody.usage = formatClientUsage(finalBody.usage, FORMATS.OPENAI);

    return { success: true, response: new Response(JSON.stringify(finalBody), { headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*" } }) };
  } catch (err) {
    console.error("[ChatCore] Chat Completions SSE→JSON failed:", errorToSave(credentials, redact(inspect(err))));
    return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Failed to convert streaming response to JSON");
  }
}
