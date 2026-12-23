import { Buffer } from "node:buffer";
import { HTTP_STATUS } from "../../config/runtimeConfig.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { createErrorResult } from "../../utils/error.js";
import { proxyAwareFetch } from "../../utils/proxyFetch.js";
import { holdsAudio, parseModelVoice } from "./_base.js";

const { baseUrl, defaultModel, defaultVoice, models } = PROVIDER_MEDIA.xai.ttsConfig;
const AUDIO_TYPES = new Map([
  ["mp3", "audio/mpeg"],
  ["wav", "audio/wav"],
  ["pcm", "audio/pcm"],
  ["mulaw", "audio/basic"],
  ["ulaw", "audio/basic"],
  ["alaw", "audio/alaw"],
]);

function upstreamFailureMessage(status) {
  if (status === HTTP_STATUS.UNAUTHORIZED || status === HTTP_STATUS.FORBIDDEN) return "Grok API key was rejected";
  if (status === HTTP_STATUS.RATE_LIMITED) return "Grok speech rate limit reached";
  if (status === HTTP_STATUS.BAD_REQUEST) return "Grok speech request was rejected";
  if (status >= HTTP_STATUS.SERVER_ERROR) return "Grok speech service unavailable";
  return "Grok speech synthesis failed";
}

export default {
  async synthesize(text, model, credentials, audioFormat = "mp3", { language, options = {}, asJson, addedModel } = {}) {
    if (!credentials?.apiKey) {
      return createErrorResult(HTTP_STATUS.UNAUTHORIZED, "A Grok API key is required for speech synthesis");
    }

    if (!addedModel && model !== defaultModel && !model?.startsWith(`${defaultModel}/`)) {
      return createErrorResult(HTTP_STATUS.BAD_REQUEST, "Unsupported Grok speech model");
    }
    const { voiceId = defaultVoice } = addedModel ?? parseModelVoice(model, defaultModel, defaultVoice, models);

    const {
      voice,
      voice_id,
      output_format,
      speed,
      optimize_streaming_latency,
      text_normalization,
      with_timestamps,
      replace,
    } = options;
    const codec = output_format?.codec ?? audioFormat;
    const audioType = AUDIO_TYPES.get(codec);
    if (!audioType) {
      return createErrorResult(HTTP_STATUS.BAD_REQUEST, "Unsupported Grok speech output format");
    }

    const proxyOptions = credentials.providerSpecificData || {};
    const upstream = await proxyAwareFetch(baseUrl, {
      method: "POST",
      redirect: "error",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${credentials.apiKey}`,
      },
      body: JSON.stringify({
        text,
        voice_id: voice_id ?? voice ?? voiceId,
        language: language || "auto",
        output_format: { ...output_format, codec },
        speed,
        optimize_streaming_latency,
        text_normalization,
        with_timestamps,
        replace,
      }),
    }, { ...proxyOptions, proxyPoolId: proxyOptions.connectionProxyPoolId });

    if (!upstream.ok) {
      await upstream.body?.cancel();
      return createErrorResult(upstream.status, upstreamFailureMessage(upstream.status));
    }

    if (with_timestamps !== true && !(await holdsAudio(upstream))) {
      await upstream.body?.cancel();
      return createErrorResult(HTTP_STATUS.BAD_GATEWAY, "Grok speech returned no audio");
    }

    if (asJson) {
      const { audio, ...details } = with_timestamps === true
        ? await upstream.json()
        : { audio: Buffer.from(await upstream.arrayBuffer()).toString("base64") };
      return { base64: audio, format: codec, details };
    }

    return {
      success: true,
      response: new Response(upstream.body, {
        headers: {
          "Content-Type": with_timestamps === true ? "application/json" : audioType,
          "Access-Control-Allow-Origin": "*",
        },
      }),
    };
  },
};
