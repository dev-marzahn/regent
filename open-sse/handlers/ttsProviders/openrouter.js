import { TTS_MODELS_CONFIG } from "../../config/ttsModels.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { parseModelVoice, responseToBase64 } from "./_base.js";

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

    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `OpenRouter TTS failed: ${res.status}`);
    }

    if (asJson) return responseToBase64(res, audioFormat);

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
