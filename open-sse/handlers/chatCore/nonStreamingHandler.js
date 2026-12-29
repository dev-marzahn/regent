import { FORMATS } from "../../translator/formats.js";
import { encodeDataUri } from "../../translator/concerns/image.js";
import { embeddedImageMarkdown } from "../../translator/concerns/imageMarkdown.js";
import { toolNameForCallId } from "../../translator/concerns/toolCall.js";
import { toOpenAIUsage } from "../../translator/concerns/usage.js";
import { ollamaBodyToOpenAI } from "../../translator/response/ollama-to-openai.js";
import { OPENAI_BLOCK } from "../../translator/schema/index.js";
import { formatClientUsage } from "../../utils/usageTracking.js";
import { createErrorResult } from "../../utils/error.js";
import { upstreamResponseHeaders } from "../../utils/upstreamHeaders.js";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";
import { parseSSEEvents, parseSSEToOpenAIResponse } from "./sseToJsonHandler.js";
import { unwrapClineEnvelope } from "../../shared/clineEnvelope.js";
import { buildRequestDetail, recordRequestDetail, extractRequestConfig, extractUsageFromResponse, saveUsageStats, formatDoneLine } from "./requestDetail.js";
import { appendRequestLog } from "@/lib/usageDb.js";
import { restoreClaudeToolNames } from "@regent/providers";
import { restoreToolNames } from "../../utils/opencodeFingerprint.js";
import { splitToolNameMap } from "../../utils/claudeToolNames.js";
import { restoreCustomToolCalls } from "../../utils/customTools.js";
import { claudeReplyFromSSE } from "./claudeReplyFromSSE.js";
import { clientReadsImages } from "./clientEndpoint.js";
import { chatReplyForClient, chatReplyFromResponses } from "./clientReply.js";
import { errorReplyFrom } from "./errorReply.js";
import { replyFromList } from "./listedReply.js";
import { finishInOpenAITerms, finishWithToolCalls } from "./openAITerms.js";
import { upstreamErrorStatus } from "../../utils/providerError.js";
import { stripAnsweredReasoning } from "./reasoning.js";
import { redactReplyErrors } from "../../utils/redactReply.js";
import { readsGeminiEvents, streamedFormat, withBlockedPromptAsFinish } from "./unaskedStream.js";

const IS_REPLY_IN_FORMAT = {
  [FORMATS.OPENAI_RESPONSES]: (reply) => reply?.object === "response",
  [FORMATS.CLAUDE]: (reply) => reply?.type === "message",
  [FORMATS.ANTIGRAVITY]: (reply) => Boolean(reply?.response),
};

/**
 * Translate non-streaming response body from provider format → OpenAI format.
 */
function readAsChatCompletion(responseBody, targetFormat, { sourceFormat, endpoint, clientBody, model, keepImages, replaysAsStream }) {
  if (targetFormat === FORMATS.OPENAI_RESPONSES) {
    const isForClaude = sourceFormat === FORMATS.CLAUDE;
    const isReply = Array.isArray(responseBody?.output) && (isForClaude || !responseBody.error);
    const fallbackModel = isForClaude ? undefined : model;
    return isReply ? chatReplyFromResponses(responseBody, { sourceFormat, endpoint, clientBody, fallbackModel }) : responseBody;
  }

  if (readsGeminiEvents(targetFormat)) {
    const reply = responseBody.response || responseBody;
    const response = replaysAsStream ? withBlockedPromptAsFinish(reply) : reply;
    if (!response?.candidates?.[0]) return responseBody;

    const candidate = response.candidates[0];
    const content = candidate.content;
    const usage = response.usageMetadata || responseBody.usageMetadata;
    let textContent = "", reasoningContent = "";
    const toolCalls = [];
    const images = [];

    if (content?.parts) {
      for (const part of content.parts) {
        if (part.thought === true && part.text) reasoningContent += part.text;
        else if (part.text !== undefined) textContent += part.text;
        if (part.functionCall) {
          toolCalls.push({
            id: `call_${toolNameForCallId(part.functionCall.name)}_${Date.now()}_${toolCalls.length}`,
            type: "function",
            function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args || {}) }
          });
        }
        const inlineData = part.inlineData || part.inline_data;
        if (inlineData?.data) {
          const mimeType = inlineData.mimeType || inlineData.mime_type || "image/png";
          const url = encodeDataUri(mimeType, inlineData.data);
          if (keepImages) images.push({ type: OPENAI_BLOCK.IMAGE_URL, image_url: { url } });
          else textContent += embeddedImageMarkdown(url);
        }
      }
    }

    const message = { role: "assistant" };
    if (textContent) message.content = textContent;
    if (reasoningContent) message.reasoning_content = reasoningContent;
    if (images.length > 0) message.images = images;
    if (toolCalls.length > 0) message.tool_calls = toolCalls;
    if (!message.content && !message.tool_calls) message.content = "";

    const finishReason = finishInOpenAITerms(candidate.finishReason, "gemini", toolCalls.length > 0);

    const result = {
      id: `chatcmpl-${response.responseId || Date.now()}`,
      object: "chat.completion",
      created: Math.floor(new Date(response.createTime || Date.now()).getTime() / 1000),
      model: response.modelVersion || "gemini",
      choices: [{ index: 0, message, finish_reason: finishReason }]
    };

    if (usage) {
      result.usage = toOpenAIUsage(usage, "gemini");
    }
    return result;
  }

  // Claude
  if (targetFormat === FORMATS.CLAUDE) {
    // Always translate a Claude-format body to OpenAI, even if `content` is
    // missing/null (e.g. M3 with max_tokens:1 spends the budget on thinking
    // and returns `content: null`). Returning the raw body would leave the
    // OpenAI client without a `choices` array and surface as a UI test error.
    if (responseBody.content && !Array.isArray(responseBody.content)) return responseBody;

    let textContent = "", thinkingContent = "";
    const toolCalls = [];

    for (const block of (responseBody.content || [])) {
      if (block.type === "text") {
        // Strip markdown code block markers (e.g. kimi wraps JSON in ```json...```)
        const raw = block.text ?? "";
        const text = raw.replace(/^\s*```\s*json\s*\n?/i, "").replace(/\n?\s*```\s*$/i, "");
        textContent += text;
      } else if (block.type === "thinking") thinkingContent += block.thinking || "";
      else if (block.type === "tool_use") {
        toolCalls.push({ id: block.id, type: "function", function: { name: block.name, arguments: JSON.stringify(block.input || {}) } });
      }
    }

    const message = { role: "assistant" };
    if (textContent) message.content = textContent;
    if (thinkingContent) message.reasoning_content = thinkingContent;
    if (toolCalls.length > 0) message.tool_calls = toolCalls;
    if (!message.content && !message.tool_calls) message.content = "";

    const finishReason = finishInOpenAITerms(responseBody.stop_reason, "claude", toolCalls.length > 0);

    const result = {
      id: `chatcmpl-${responseBody.id || Date.now()}`,
      object: "chat.completion",
      created: Math.floor(Date.now() / 1000),
      model: responseBody.model || "claude",
      choices: [{ index: 0, message, finish_reason: finishReason }]
    };

    if (responseBody.usage) {
      result.usage = toOpenAIUsage(responseBody.usage, "claude");
    }
    return result;
  }

  // Ollama
  if (targetFormat === FORMATS.OLLAMA) {
    return ollamaBodyToOpenAI(responseBody);
  }

  return responseBody;
}

/**
 * Handle non-streaming response from provider.
 */
export async function handleNonStreamingResponse(options) {
  return readNonStreamingResponse(options).finally(options.trackDone);
}

const badGateway = (message) => ({ failure: { status: HTTP_STATUS.BAD_GATEWAY, message } });

async function readStreamedReply(providerResponse, { model, sourceFormat, targetFormat, keepImages, redact }) {
  const events = redactReplyErrors(parseSSEEvents(await providerResponse.text()), redact);
  const streamFormat = streamedFormat(events, targetFormat);
  const isClaudeThroughout = streamFormat === FORMATS.CLAUDE && sourceFormat === FORMATS.CLAUDE;
  const completion = parseSSEToOpenAIResponse(events, model, streamFormat, { keepImages });
  if (!completion) return badGateway("Invalid SSE response for non-streaming request");
  if (completion.error) {
    const status = upstreamErrorStatus(completion.error.status);
    return { failure: { status, message: completion.error.message || "Upstream SSE stream failed" } };
  }
  return {
    responseBody: isClaudeThroughout ? claudeReplyFromSSE(events, completion) : completion,
    bodyFormat: isClaudeThroughout ? FORMATS.CLAUDE : FORMATS.OPENAI,
    completion,
  };
}

async function readJsonReply(providerResponse, { provider, model, targetFormat, keepImages }) {
  try {
    const received = await providerResponse.json();
    const responseBody = Array.isArray(received) ? replyFromList(received, { model, targetFormat, keepImages }) : received;
    if (!responseBody) return badGateway(`Unreadable JSON response from ${provider}`);
    const bodyFormat = Array.isArray(responseBody?.choices) ? FORMATS.OPENAI : targetFormat;
    return { responseBody, bodyFormat, completion: null };
  } catch (err) {
    console.error(`[ChatCore] Failed to parse JSON from ${provider}:`, err.name);
    return badGateway(`Invalid JSON response from ${provider}`);
  }
}

async function readNonStreamingResponse({ traceAttempt, providerResponse, provider, model, sourceFormat, targetFormat, body, clientBody = body, stream, replaysAsStream = false, translatedBody, finalBody, requestStartTime, connectionId, apiKey, apiKeyId = null, clientRawRequest, onRequestSuccess, redact, reqLogger, toolNameMap, customToolNames, appendLog, pxpipe, reqTag, log }) {
  const contentType = providerResponse.headers.get("content-type") || "";
  const keepImages = clientReadsImages(sourceFormat, clientRawRequest?.endpoint);
  const reply = contentType.includes("text/event-stream")
    ? await readStreamedReply(providerResponse, { model, sourceFormat, targetFormat, keepImages, redact })
    : await readJsonReply(providerResponse, { provider, model, targetFormat, keepImages });
  if (reply.failure) {
    const { status, message } = reply.failure;
    appendLog({ status: `FAILED ${status}` });
    return createErrorResult(status, message);
  }
  const { bodyFormat, completion } = reply;
  let { responseBody } = reply;

  // Unwrap before any consumer reads choices/usage so non-stream clients get a
  // bare OpenAI body and usage tracking sees data.usage. No-op unless the
  // provider opts in via transport.quirks.clineEnvelope.
  responseBody = redactReplyErrors(unwrapClineEnvelope(responseBody, provider), redact);

  reqLogger.logProviderResponse(providerResponse.status, providerResponse.statusText, providerResponse.headers, responseBody);
  if (onRequestSuccess) {
    Promise.resolve()
      .then(onRequestSuccess)
      .catch(err => {
        console.error("[ChatCore] onRequestSuccess failed:", err?.message || err);
      });
  }

  const { claudeToolNames } = splitToolNameMap(provider, toolNameMap);
  responseBody = claudeToolNames && bodyFormat === FORMATS.CLAUDE
    ? restoreClaudeToolNames(responseBody, claudeToolNames)
    : restoreToolNames(responseBody, toolNameMap);

  const usage = extractUsageFromResponse(responseBody);
  appendLog({ tokens: usage, status: "200 OK" });
  saveUsageStats({ provider, model, tokens: usage, connectionId, apiKey, apiKeyId, traceId: traceAttempt?.traceId, endpoint: clientRawRequest?.endpoint, silent: true });
  if (log?.line) log.line(reqTag, "📊", formatDoneLine({ usage, latency: { total: Date.now() - requestStartTime } }));

  const isInClientFormat = bodyFormat === sourceFormat;
  const replyBeforeConversion = errorReplyFrom(responseBody, bodyFormat, { sourceFormat, replaysAsStream }) ?? (isInClientFormat
    ? responseBody
    : readAsChatCompletion(responseBody, bodyFormat, { sourceFormat, endpoint: clientRawRequest?.endpoint, clientBody, model, keepImages, replaysAsStream }));
  stripAnsweredReasoning(replyBeforeConversion?.choices, { sourceFormat, endpoint: clientRawRequest?.endpoint });
  const translatedResponse = isInClientFormat
    ? restoreCustomToolCalls(replyBeforeConversion, customToolNames)
    : chatReplyForClient(replyBeforeConversion, { sourceFormat, customToolNames });
  const isChatReply = !IS_REPLY_IN_FORMAT[sourceFormat]?.(translatedResponse);

  // Fix finish_reason for tool_calls: some providers return non-standard values (e.g. "other")
  if (translatedResponse?.choices?.[0]) {
    const choice = translatedResponse.choices[0];
    const msg = choice.message;
    const hasToolCalls = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0;
    if (hasToolCalls) choice.finish_reason = finishWithToolCalls(choice.finish_reason);
  }

  if (isChatReply) {
    // Ensure OpenAI-required fields
    if (!translatedResponse.object) translatedResponse.object = "chat.completion";
    if (!translatedResponse.created) translatedResponse.created = Math.floor(Date.now() / 1000);

    // Strip Azure-specific fields
    delete translatedResponse.prompt_filter_results;
    if (translatedResponse?.choices) {
      for (const choice of translatedResponse.choices) delete choice.content_filter_results;
    }
  }

  const clientUsage = translatedResponse?.usage ? formatClientUsage(translatedResponse.usage, sourceFormat) : null;
  if (clientUsage) {
    translatedResponse.usage = clientUsage;
  }

  reqLogger.logConvertedResponse(translatedResponse);

  const recordedChoice = (replyBeforeConversion?.choices ?? completion?.choices)?.[0];
  const totalLatency = Date.now() - requestStartTime;
  recordRequestDetail(traceAttempt, buildRequestDetail({
    provider, model, connectionId,
    latency: { ttft: totalLatency, total: totalLatency },
    tokens: usage || { prompt_tokens: 0, completion_tokens: 0 },
    request: extractRequestConfig(clientBody, stream, clientRawRequest?.regentHeaders),
    providerRequest: finalBody || translatedBody || null,
    providerResponse: responseBody || null,
    response: {
      content: recordedChoice?.message?.content || translatedResponse?.content || null,
      thinking: recordedChoice?.message?.reasoning_content || translatedResponse?.reasoning_content || null,
      finish_reason: recordedChoice?.finish_reason || "unknown"
    },
    pxpipe,
    status: "success"
  }, { endpoint: clientRawRequest?.endpoint || null })).catch(err => {
    console.error("[RequestDetail] Failed to save:", err.message);
  });

  return {
    success: true,
    clientUsage,
    response: new Response(JSON.stringify(translatedResponse), {
      headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": "*", ...upstreamResponseHeaders(providerResponse.headers) }
    })
  };
}
