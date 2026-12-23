import { FORMATS } from "../../translator/formats.js";
import { openAICompletionToClaudeMessage } from "../../translator/concerns/claudeMessage.js";
import { responsesBodyToOpenAICompletion } from "../../translator/concerns/responsesBody.js";
import { toOpenAIUsage } from "../../translator/concerns/usage.js";
import { ollamaBodyToOpenAI } from "../../translator/response/ollama-to-openai.js";
import { formatClientUsage } from "../../utils/usageTracking.js";
import { createErrorResult } from "../../utils/error.js";
import { upstreamResponseHeaders } from "../../utils/upstreamHeaders.js";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";
import { parseSSEEvents, parseSSEToOpenAIResponse, streamedFormat } from "./sseToJsonHandler.js";
import { unwrapClineEnvelope } from "../../shared/clineEnvelope.js";
import { buildRequestDetail, recordRequestDetail, extractRequestConfig, extractUsageFromResponse, saveUsageStats, formatDoneLine } from "./requestDetail.js";
import { appendRequestLog } from "@/lib/usageDb.js";
import { restoreClaudeToolNames } from "@regent/providers";
import { restoreToolNames } from "../../utils/opencodeFingerprint.js";
import { splitToolNameMap } from "../../utils/claudeToolNames.js";
import { OPENAI_FINISH, RESPONSES_INCOMPLETE_REASON, RESPONSES_ITEM, RESPONSES_STATUS, ROLE } from "../../translator/schema/index.js";
import { claudeReplyFromSSE } from "./claudeReplyFromSSE.js";
import { inOpenAITerms } from "./openAITerms.js";
import { stripAnsweredReasoning } from "./reasoning.js";

const INCOMPLETE_REASON_BY_FINISH = {
  [OPENAI_FINISH.LENGTH]: RESPONSES_INCOMPLETE_REASON.MAX_OUTPUT_TOKENS,
  [OPENAI_FINISH.CONTENT_FILTER]: RESPONSES_INCOMPLETE_REASON.CONTENT_FILTER,
};

/**
 * Convert an OpenAI Chat Completions non-streaming response body into the
 * OpenAI Responses API shape. Used when a Responses-format client (e.g. Codex)
 * is routed to a Chat Completions upstream and `stream:false` — the streaming
 * path already emits Responses events, but the JSON path returned a raw
 * `chat.completion` body, so tool_calls were invisible to Responses clients.
 */
function extractCustomToolInput(argumentsValue) {
  const argumentsText = typeof argumentsValue === "string" ? argumentsValue : JSON.stringify(argumentsValue || {});
  try {
    const parsed = JSON.parse(argumentsText);
    if (parsed && typeof parsed === "object" && typeof parsed.input === "string") return parsed.input;
  } catch { /* raw freeform input */ }
  return argumentsText;
}

function openAICompletionToResponses(responseBody, customToolNames = null) {
  const choice = responseBody?.choices?.[0];
  if (!choice) return responseBody;

  const message = choice.message || {};
  const output = [];

  // Reasoning → a reasoning item (summary text), mirroring the streaming path.
  const reasoning = message.reasoning_content || message.reasoning;
  if (typeof reasoning === "string" && reasoning.length > 0) {
    output.push({
      type: RESPONSES_ITEM.REASONING,
      summary: [{ type: RESPONSES_ITEM.SUMMARY_TEXT, text: reasoning }],
    });
  }

  // Assistant text → a message item with output_text content.
  const text = typeof message.content === "string" ? message.content : "";
  if (text.length > 0) {
    output.push({
      type: RESPONSES_ITEM.MESSAGE,
      role: ROLE.ASSISTANT,
      content: [{ type: RESPONSES_ITEM.OUTPUT_TEXT, text, annotations: [] }],
    });
  }

  // tool_calls → function_call/custom_tool_call items (Responses-native tool shape).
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
  const incompleteReason = INCOMPLETE_REASON_BY_FINISH[choice.finish_reason];

  return {
    id: `resp_${responseBody.id || ""}`.replace(/^resp_chatcmpl-/, "resp_"),
    object: "response",
    created_at: responseBody.created || Math.floor(Date.now() / 1000),
    model: responseBody.model || "unknown",
    status: incompleteReason ? RESPONSES_STATUS.INCOMPLETE : RESPONSES_STATUS.COMPLETED,
    ...(incompleteReason && { incomplete_details: { reason: incompleteReason } }),
    background: false,
    error: null,
    output,
    usage: formatClientUsage(usage, FORMATS.OPENAI_RESPONSES),
  };
}

const FROM_CHAT_REPLY = {
  [FORMATS.OPENAI_RESPONSES]: openAICompletionToResponses,
  [FORMATS.CLAUDE]: openAICompletionToClaudeMessage,
};

export function chatReplyForClient(chatReply, { sourceFormat, customToolNames, providerReply, providerFormat }) {
  const convert = FROM_CHAT_REPLY[sourceFormat];
  return convert ? convert(inOpenAITerms(chatReply, providerReply, providerFormat), customToolNames) : chatReply;
}

/**
 * Translate non-streaming response body from provider format → OpenAI format.
 */
function readAsChatCompletion(responseBody, targetFormat, sourceFormat, clientBody) {
  if (targetFormat === FORMATS.OPENAI_RESPONSES && sourceFormat === FORMATS.CLAUDE && Array.isArray(responseBody?.output)) {
    return responsesBodyToOpenAICompletion(responseBody, { sourceFormat, clientBody });
  }

  // Gemini / Antigravity
  if (targetFormat === FORMATS.GEMINI || targetFormat === FORMATS.ANTIGRAVITY || targetFormat === FORMATS.GEMINI_CLI || targetFormat === FORMATS.VERTEX) {
    const response = responseBody.response || responseBody;
    if (!response?.candidates?.[0]) return responseBody;

    const candidate = response.candidates[0];
    const content = candidate.content;
    const usage = response.usageMetadata || responseBody.usageMetadata;
    let textContent = "", reasoningContent = "";
    const toolCalls = [];

    if (content?.parts) {
      for (const part of content.parts) {
        if (part.thought === true && part.text) reasoningContent += part.text;
        else if (part.text !== undefined) textContent += part.text;
        if (part.functionCall) {
          toolCalls.push({
            id: `call_${part.functionCall.name}_${Date.now()}_${toolCalls.length}`,
            type: "function",
            function: { name: part.functionCall.name, arguments: JSON.stringify(part.functionCall.args || {}) }
          });
        }
        // Handle inline image data (from image generation models)
        const inlineData = part.inlineData || part.inline_data;
        if (inlineData?.data) {
          const mimeType = inlineData.mimeType || inlineData.mime_type || "image/png";
          textContent += `\n![image](data:${mimeType};base64,${inlineData.data})\n`;
        }
      }
    }

    const message = { role: "assistant" };
    if (textContent) message.content = textContent;
    if (reasoningContent) message.reasoning_content = reasoningContent;
    if (toolCalls.length > 0) message.tool_calls = toolCalls;
    if (!message.content && !message.tool_calls) message.content = "";

    let finishReason = (candidate.finishReason || "stop").toLowerCase();
    if (finishReason === "stop" && toolCalls.length > 0) finishReason = "tool_calls";

    const result = {
      id: `chatcmpl-${response.responseId || Date.now()}`,
      object: "chat.completion",
      created: Math.floor(new Date(response.createTime || Date.now()).getTime() / 1000),
      model: response.modelVersion || "gemini",
      choices: [{ index: 0, message, finish_reason: finishReason }]
    };

    if (usage) {
      result.usage = {
        prompt_tokens: (usage.promptTokenCount || 0) + (usage.thoughtsTokenCount || 0),
        completion_tokens: usage.candidatesTokenCount || 0,
        total_tokens: usage.totalTokenCount || 0
      };
      if (usage.thoughtsTokenCount > 0) {
        result.usage.completion_tokens_details = { reasoning_tokens: usage.thoughtsTokenCount };
      }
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

    let finishReason = responseBody.stop_reason || "stop";
    if (finishReason === "end_turn") finishReason = "stop";
    if (finishReason === "tool_use") finishReason = "tool_calls";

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

async function readStreamedReply(providerResponse, { model, sourceFormat, targetFormat }) {
  const events = parseSSEEvents(await providerResponse.text());
  const streamFormat = streamedFormat(events, targetFormat);
  const isClaudeThroughout = streamFormat === FORMATS.CLAUDE && sourceFormat === FORMATS.CLAUDE;
  const completion = parseSSEToOpenAIResponse(events, model, streamFormat);
  if (!completion) return badGateway("Invalid SSE response for non-streaming request");
  if (completion.error) {
    const upstreamStatus = Number(completion.error.status);
    const status = Number.isInteger(upstreamStatus) && upstreamStatus >= 400 && upstreamStatus <= 599
      ? upstreamStatus
      : HTTP_STATUS.BAD_GATEWAY;
    return { failure: { status, message: completion.error.message || "Upstream SSE stream failed" } };
  }
  return {
    responseBody: isClaudeThroughout ? claudeReplyFromSSE(events, completion) : completion,
    bodyFormat: isClaudeThroughout ? FORMATS.CLAUDE : FORMATS.OPENAI,
    completion,
  };
}

async function readJsonReply(providerResponse, { provider, targetFormat }) {
  try {
    const responseBody = await providerResponse.json();
    const bodyFormat = Array.isArray(responseBody?.choices) ? FORMATS.OPENAI : targetFormat;
    return { responseBody, bodyFormat, completion: null };
  } catch (err) {
    console.error(`[ChatCore] Failed to parse JSON from ${provider}:`, err.message);
    return badGateway(`Invalid JSON response from ${provider}`);
  }
}

async function readNonStreamingResponse({ traceAttempt, providerResponse, provider, model, sourceFormat, targetFormat, body, clientBody = body, stream, translatedBody, finalBody, requestStartTime, connectionId, apiKey, apiKeyId = null, clientRawRequest, onRequestSuccess, reqLogger, toolNameMap, customToolNames, appendLog, pxpipe, reqTag, log }) {
  const contentType = providerResponse.headers.get("content-type") || "";
  const reply = contentType.includes("text/event-stream")
    ? await readStreamedReply(providerResponse, { model, sourceFormat, targetFormat })
    : await readJsonReply(providerResponse, { provider, targetFormat });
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
  responseBody = unwrapClineEnvelope(responseBody, provider);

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
  const chatReply = isInClientFormat ? null : readAsChatCompletion(responseBody, bodyFormat, sourceFormat, clientBody);
  const translatedResponse = isInClientFormat
    ? responseBody
    : chatReplyForClient(chatReply, { sourceFormat, customToolNames, providerReply: responseBody, providerFormat: bodyFormat });
  const isClaudeMessageResponse = sourceFormat === FORMATS.CLAUDE && translatedResponse?.type === "message";
  // Responses-format translation produces a `object:"response"` body with no
  // `choices`; skip the Chat-Completions-specific post-processing below for it.
  const isResponsesResponse = sourceFormat === FORMATS.OPENAI_RESPONSES && translatedResponse?.object === "response";

  // Fix finish_reason for tool_calls: some providers return non-standard values (e.g. "other")
  if (translatedResponse?.choices?.[0]) {
    const choice = translatedResponse.choices[0];
    const msg = choice.message;
    const hasToolCalls = Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0;
    if (hasToolCalls && choice.finish_reason !== "tool_calls") {
      choice.finish_reason = "tool_calls";
    }
  }

  // Ensure OpenAI-required fields
  if (!isClaudeMessageResponse && !isResponsesResponse) {
    if (!translatedResponse.object) translatedResponse.object = "chat.completion";
    if (!translatedResponse.created) translatedResponse.created = Math.floor(Date.now() / 1000);
  }

  // Strip Azure-specific fields
  if (!isClaudeMessageResponse && !isResponsesResponse) {
    delete translatedResponse.prompt_filter_results;
    if (translatedResponse?.choices) {
      for (const choice of translatedResponse.choices) delete choice.content_filter_results;
    }
  }

  const clientUsage = translatedResponse?.usage ? formatClientUsage(translatedResponse.usage, sourceFormat) : null;
  if (clientUsage) {
    translatedResponse.usage = clientUsage;
  }

  // Strip answered reasoning_content (kept when it is the only output, and for
  // Gemini-native clients, which render it as a thought part).
  if (!isClaudeMessageResponse && !isResponsesResponse) {
    stripAnsweredReasoning(translatedResponse?.choices, clientRawRequest?.endpoint);
  }

  reqLogger.logConvertedResponse(translatedResponse);

  const recordedChoice = ((chatReply ?? responseBody)?.choices ?? completion?.choices)?.[0];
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
