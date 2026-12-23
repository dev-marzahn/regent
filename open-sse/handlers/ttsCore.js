import { Buffer } from "node:buffer";
import { createErrorResult } from "../utils/error.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { getTtsAdapter, synthesizeViaConfig } from "./ttsProviders/index.js";
import { findAddedModel } from "./ttsProviders/speechModels.js";
import { runCoreInProxyScope } from "../utils/proxyScope.js";
import { knownSecrets, maskString, redactValues } from "../utils/maskSecrets.cjs";

// Re-export voice fetchers + voices APIs for backward compat with existing routes
export {
  VOICE_FETCHERS,
  fetchEdgeTtsVoices,
  fetchLocalDeviceVoices,
  fetchElevenLabsVoices,
  fetchElevenLabsModels,
} from "./ttsProviders/index.js";

// ── Response Formatter (DRY) ───────────────────────────────────
function createTtsResponse({ base64: base64Audio, format, details }, asJson) {
  const audioBuffer = Buffer.from(base64Audio, "base64");

  if (asJson) {
    return {
      success: true,
      response: new Response(JSON.stringify({ ...details, audio: base64Audio, format }), {
        headers: {
          "Content-Type": "application/json",
          "Access-Control-Allow-Origin": "*",
        },
      }),
    };
  }

  // Binary format (default): return raw audio
  return {
    success: true,
    response: new Response(audioBuffer, {
      headers: {
        "Content-Type": `audio/${format}`,
        "Content-Length": String(audioBuffer.length),
        "Access-Control-Allow-Origin": "*",
      },
    }),
  };
}

// ── Core handler ───────────────────────────────────────────────
/**
 * Synthesize text to audio. Provider logic lives in `./ttsProviders/{id}.js`
 * or is dispatched generically via `ttsConfig.format`.
 *
 * @returns {Promise<{success, response, status?, error?}>}
 */
// Every fetch this handler makes (upstream call, token refresh on 401) goes
// through the connection's proxy, like chat requests do. Callbacks run outside it.
export async function handleTtsCore(args) {
  return runCoreInProxyScope(args, handleTtsCoreInScope);
}

async function handleTtsCoreInScope({ provider, model, input, credentials, responseFormat = "mp3", language, style, options, addedModelIds = [] }) {
  if (!input?.trim()) {
    return createErrorResult(HTTP_STATUS.BAD_REQUEST, "Missing required field: input");
  }

  const asJson = responseFormat === "json";
  const audioFormat = asJson ? undefined : responseFormat;

  try {
    const addedModel = findAddedModel(provider, model, addedModelIds);
    // Special-case adapters (google-tts, edge-tts, local-device, elevenlabs, openai, openrouter, gemini, xiaomi-mimo)
    const adapter = getTtsAdapter(provider);
    if (adapter) {
      const result = await adapter.synthesize(input.trim(), model, credentials, audioFormat, { language, style, options, asJson, addedModel });
      // Adapter may return a full {success, response} (legacy) or {base64, format}
      if (result.success !== undefined) return result;
      return createTtsResponse(result, asJson);
    }

    // Generic config-driven (hyperbolic, deepgram, nvidia, huggingface, inworld, cartesia, playht, coqui, tortoise, qwen, ...)
    const result = await synthesizeViaConfig(provider, input.trim(), model, credentials, options, addedModel);
    if (result) return createTtsResponse(result, asJson);

    return createErrorResult(HTTP_STATUS.BAD_REQUEST, `Provider '${provider}' does not support TTS via this route.`);
  } catch (err) {
    const message = maskString(redactValues(err.message, knownSecrets(credentials)));
    const failure = createErrorResult(err.status || HTTP_STATUS.BAD_GATEWAY, message || "TTS synthesis failed");
    return { ...failure, requestAtFault: err.requestAtFault === true };
  }
}
