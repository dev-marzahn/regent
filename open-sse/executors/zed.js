// ZedHostedExecutor — routes requests to Zed's hosted LLM aggregator
// (cloud.zed.dev/completions), a multi-format proxy fronting
// Anthropic/OpenAI/Google/xAI depending on the requested model.
//
// Wire protocol: POST /completions with an NDJSON/SSE-ish body-per-line
// response stream (`{"event": <provider-shaped-chunk>}` / `{"status": ...}` /
// `[DONE]`), authenticated with a short-lived LLM bearer token exchanged from
// the RSA-decrypted access_token (see open-sse/shared/zedAuth.js). The
// provider-shaped chunk is Claude/Gemini/OpenAI-Responses/xAI(OpenAI-shaped)
// depending on which upstream Zed fronts for the model — translated back to
// OpenAI Chat Completions by reusing the existing translators.
//
// Overrides execute() entirely (does NOT use DefaultExecutor's pipeline) because the Zed wire
// shape (thread envelope, LLM-token exchange, NDJSON status frames) doesn't
// fit the generic transformRequest/buildUrl contract.

import { BaseExecutor } from "./base.js";
import { FORMATS } from "../translator/formats.js";
import { applyCacheLifetime, fixToolUseOrdering, withoutNoneWhenNoTools } from "../translator/formats/claude.js";
import { initState } from "../translator/index.js";
import { openaiToClaudeRequest } from "../translator/request/openai-to-claude.js";
import { openaiToGeminiRequest } from "../translator/request/openai-to-gemini.js";
import { openaiToOpenAIResponsesRequest } from "../translator/request/openai-responses.js";
import { claudeToOpenAIResponse } from "../translator/response/claude-to-openai.js";
import { geminiToOpenAIResponse } from "../translator/response/gemini-to-openai.js";
import { openaiResponsesToOpenAIResponse } from "../translator/response/openai-responses.js";
import {
  ZED_HEADERS,
  resolveZedModels,
  zedLlmFetch,
} from "../shared/zedAuth.js";
import { withCustomToolsAsChatFunctions } from "../utils/customTools.js";
import { recordRenamedToolNames } from "../utils/opencodeFingerprint.js";
import { redactorFor } from "../utils/maskSecrets.cjs";
import { chatChunksUntilError } from "../utils/convertedStreamErrors.js";
import { SSE_DONE } from "../utils/sseConstants.js";
import { parseSSELine } from "../utils/streamHelpers.js";
import { withOneResponsesFailure } from "../utils/oneResponsesFailure.js";

// Wire values for the `provider` field of POST /completions. These are NOT
// display names: cloud.zed.dev matches them exactly, and an unrecognized value
// fails the whole request with `500 {"message":"An internal server error
// occurred."}` before the model is ever looked at. Spellings come from Zed's
// own GET /models catalog: `anthropic`, `open_ai`, `google` (note underscore),
// `x_ai` follows the same convention — so feeding a catalog value back through
// normalizeZedProvider is identity.
const ZED_PROVIDER = {
  anthropic: "anthropic",
  openai: "open_ai",
  google: "google",
  xai: "x_ai",
};

function normalizeZedProvider(value, model) {
  const raw = String(value || "").toLowerCase();
  if (raw === "anthropic") return ZED_PROVIDER.anthropic;
  if (raw === "openai" || raw === "open_ai") return ZED_PROVIDER.openai;
  if (raw === "google" || raw === "gemini") return ZED_PROVIDER.google;
  if (raw === "xai" || raw === "x_ai" || raw === "x-ai") return ZED_PROVIDER.xai;

  const m = String(model || "").toLowerCase();
  if (m.includes("claude")) return ZED_PROVIDER.anthropic;
  if (m.includes("gemini")) return ZED_PROVIDER.google;
  if (m.includes("grok") || m.includes("xai")) return ZED_PROVIDER.xai;
  return ZED_PROVIDER.openai;
}

function buildProviderRequest(provider, model, body, stream, credentials, asksForOneHour) {
  if (provider === ZED_PROVIDER.anthropic) {
    const claudeRequest = openaiToClaudeRequest(model, withCustomToolsAsChatFunctions(body), true);
    claudeRequest.messages = fixToolUseOrdering(claudeRequest.messages);
    applyCacheLifetime(claudeRequest, asksForOneHour);
    return withoutNoneWhenNoTools(claudeRequest);
  }
  if (provider === ZED_PROVIDER.google) {
    const geminiRequest = openaiToGeminiRequest(model, withCustomToolsAsChatFunctions(body), true);
    // Zed's hosted Gemini backend speaks the Vertex safety vocabulary, not the
    // public Gemini API enum the shared translator emits (`OFF`, `CIVIC_INTEGRITY`,
    // `DANGEROUS_CONTENT`). Drop client-side safetySettings for the Zed Google
    // path so Zed applies its own defaults — scoped here so native Gemini/
    // Antigravity is untouched.
    delete geminiRequest.safetySettings;
    return geminiRequest;
  }
  if (provider === ZED_PROVIDER.openai) {
    return openaiToOpenAIResponsesRequest(model, body, true, credentials);
  }
  // xAI is OpenAI-shaped — forward as-is.
  return { ...(body || {}), model, stream: stream !== false };
}

const STREAM_FORMAT = {
  [ZED_PROVIDER.anthropic]: FORMATS.CLAUDE,
  [ZED_PROVIDER.google]: FORMATS.GEMINI,
  [ZED_PROVIDER.openai]: FORMATS.OPENAI_RESPONSES,
  [ZED_PROVIDER.xai]: FORMATS.OPENAI,
};

function initProviderState(provider, model) {
  const state = initState(STREAM_FORMAT[provider]);
  if (provider === ZED_PROVIDER.xai) state.model = model;
  return state;
}

function convertProviderEvent(provider, event, state) {
  if (provider === ZED_PROVIDER.anthropic) return claudeToOpenAIResponse(event, state);
  if (provider === ZED_PROVIDER.google) return geminiToOpenAIResponse(event, state);
  if (provider === ZED_PROVIDER.openai) return openaiResponsesToOpenAIResponse(event, state);
  return event;
}

const sseOf = (event) => `data: ${JSON.stringify(event)}\n\n`;

function unwrapZedLine(line) {
  let text = line.replace(/\r$/, "").trim();
  if (!text) return null;
  if (text.startsWith("data:")) text = text.slice(5).trimStart();
  if (text === "[DONE]") return { done: true };
  try {
    const parsed = JSON.parse(text);
    if (parsed && Object.prototype.hasOwnProperty.call(parsed, "event")) {
      return { event: parsed.event };
    }
    if (parsed && Object.prototype.hasOwnProperty.call(parsed, "status")) {
      return { status: parsed.status };
    }
    return { event: parsed };
  } catch {
    return null;
  }
}

function normalizeStatus(status) {
  if (!status) return null;
  if (typeof status === "string") return { type: status };
  if (typeof status === "object") {
    const key = Object.keys(status)[0];
    if (key && typeof status[key] === "object") return { type: key, ...status[key] };
    return status;
  }
  return null;
}

function providerSseOf(line) {
  const payload = unwrapZedLine(line);
  if (payload?.done) return SSE_DONE;
  if (payload?.event) return sseOf(payload.event);
  const status = normalizeStatus(payload?.status);
  if (status?.type === "stream_ended") return SSE_DONE;
  const failed = status?.failed || (status?.type === "failed" && status);
  if (!failed) return "";
  const message = String(failed.message || failed.error || failed.code || "request failed");
  return sseOf({ type: "error", error: { message, code: failed.code } });
}

function convertedLines(convertLine, ending = () => "") {
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let unfinishedLine = "";
  const send = (controller, text) => {
    if (text) controller.enqueue(encoder.encode(text));
  };

  return new TransformStream({
    transform(chunk, controller) {
      const lines = (unfinishedLine + decoder.decode(chunk, { stream: true })).split("\n");
      unfinishedLine = lines.pop();
      send(controller, lines.map(convertLine).join(""));
    },
    flush(controller) {
      send(controller, convertLine(unfinishedLine + decoder.decode()) + ending());
    },
  });
}

function wrapZedCompletionStream(response, provider, model, redact) {
  if (!response.ok || !response.body) return response;

  const state = initProviderState(provider, model);
  const providerEvents = chatChunksUntilError({
    format: STREAM_FORMAT[provider],
    redact,
    convert: (event) => convertProviderEvent(provider, event, state),
  });
  let done = false;

  const finish = () => {
    if (done || providerEvents.hasFailed()) return "";
    done = true;
    const finalChunks = [convertProviderEvent(provider, null, state) ?? []].flat();
    return finalChunks.map(sseOf).join("") + SSE_DONE;
  };

  const chatSseOf = (line) => {
    if (done) return "";
    const event = parseSSELine(line);
    if (event?.done === true) return finish();
    return providerEvents.chunksFor(event).map(sseOf).join("");
  };

  const events = response.body.pipeThrough(convertedLines(providerSseOf));
  const eventsWithOneFailure =
    provider === ZED_PROVIDER.openai ? withOneResponsesFailure(events) : events;
  const transformed = eventsWithOneFailure.pipeThrough(convertedLines(chatSseOf, finish));

  return new Response(transformed, {
    status: response.status,
    statusText: response.statusText,
    headers: {
      "Content-Type": "text/event-stream",
      "Cache-Control": "no-cache",
    },
  });
}

class ZedExecutor extends BaseExecutor {
  constructor() {
    super("zed");
  }

  async resolveModel(model, credentials, signal, log) {
    try {
      const catalog = await resolveZedModels(credentials, { config: this.config, signal });
      let raw = catalog?.rawById?.get(model) ?? null;
      if (!raw) {
        const refreshed = await resolveZedModels(credentials, {
          config: this.config,
          signal,
          forceRefresh: true,
        });
        raw = refreshed?.rawById?.get(model) ?? null;
      }
      return { raw, provider: normalizeZedProvider(raw?.provider, model) };
    } catch (error) {
      const message = redactorFor(credentials)(error instanceof Error ? error.message : String(error));
      log?.warn?.("ZED", `model catalog unavailable, inferring provider for ${model}: ${message}`);
      return { raw: null, provider: normalizeZedProvider(null, model) };
    }
  }

  async execute({ model, body, stream, credentials, asksForOneHour, signal, log, proxyOptions = null }) {
    const { provider } = await this.resolveModel(model, credentials, signal, log);
    const { _toolNameMap, ...providerRequest } = buildProviderRequest(provider, model, body, stream, credentials, asksForOneHour);
    recordRenamedToolNames(body, _toolNameMap);
    const bodyRecord = body || {};
    const payload = {
      thread_id: bodyRecord.thread_id || credentials?._clientSessionId,
      prompt_id: bodyRecord.prompt_id,
      provider,
      model,
      provider_request: providerRequest,
    };

    const { response, token } = await zedLlmFetch(credentials, "/completions", {
      config: this.config,
      signal,
      fetchOptions: {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/x-ndjson, text/event-stream, */*",
          "User-Agent": "regent/zed",
          "x-zed-version": this.config?.appVersion?.toString() || "0.200.0",
          [ZED_HEADERS.clientSupportsStatus]: "true",
          [ZED_HEADERS.clientSupportsStreamEnded]: "true",
        },
        body: JSON.stringify(payload),
      },
    });

    const redact = redactorFor(credentials, token);
    const wrapped = response.ok ? wrapZedCompletionStream(response, provider, model, redact) : response;
    return {
      response: wrapped,
      url: `${this.config?.llmBaseUrl || "https://cloud.zed.dev"}/completions`,
      headers: { "Content-Type": "application/json", Authorization: "Bearer <zed-llm-token>" },
      transformedBody: payload,
    };
  }

  parseError(response, bodyText) {
    let parsed = null;
    try {
      parsed = JSON.parse(bodyText || "{}");
    } catch {
      parsed = null;
    }

    const errorObj = parsed?.error || undefined;
    const code = parsed?.code || errorObj?.code || "";
    const rawMessage =
      parsed?.message || errorObj?.message || bodyText || response.statusText;
    if (code === "trial_blocked") {
      return {
        status: response.status,
        message: `Zed trial access is blocked upstream. The account can list hosted models, but Zed is refusing completions until trial/billing access is enabled or unblocked. Zed says: ${rawMessage}`,
      };
    }
    if (code) {
      return { status: response.status, message: `Zed ${code}: ${rawMessage}` };
    }
    return { status: response.status, message: rawMessage || `Zed upstream error: ${response.status}` };
  }

  async refreshCredentials() {
    // Zed uses a long-lived RSA-decrypted access_token — no OAuth refresh.
    return null;
  }

  needsRefresh() {
    return false;
  }
}

export default ZedExecutor;
