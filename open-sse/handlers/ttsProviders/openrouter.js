import { TTS_MODELS_CONFIG } from "../../config/ttsModels.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { parseModelVoice, requireAudio, responseToBase64, throwUpstreamError } from "./_base.js";

const { baseUrl, defaultModel, headers } = PROVIDER_MEDIA.openrouter.ttsConfig;
const { voices } = TTS_MODELS_CONFIG.openrouter;

export default {
  async synthesize(text, model, credentials, audioFormat = "mp3", { options = {}, asJson, addedModel } = {}) {
    if (!credentials?.apiKey) throw new Error("No OpenRouter API key configured");

    const [vendor, slug] = model?.split("/", 2) || [];
    const namespacedModel = vendor && slug ? `${vendor}/${slug}` : defaultModel;
    const { modelId, voiceId } = addedModel ?? parseModelVoice(model, defaultModel, "", [namespacedModel]);
    const voice = voiceId || options.voice || voices[modelId]?.[0]?.id;

    const res = await fetch(baseUrl, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${credentials.apiKey}`,
        ...headers,
      },
      body: JSON.stringify({ model: modelId, input: text, voice, response_format: audioFormat }),
    });

    if (!res.ok) await throwUpstreamError(res);

    if (asJson) return responseToBase64(res, audioFormat);
    await requireAudio(res);

    return {
      success: true,
      response: new Response(res.body, {
        headers: {
          "Content-Type": res.headers.get("content-type") || (audioFormat === "mp3" ? "audio/mpeg" : `audio/${audioFormat}`),
          "Access-Control-Allow-Origin": "*",
        },
      }),
    };
  },
};
