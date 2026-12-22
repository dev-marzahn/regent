// OpenAI TTS — model format: "tts-model/voice"
import { Buffer } from "node:buffer";
import { TTS_MODELS_CONFIG } from "../../config/ttsModels.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";

const DEFAULT_TTS_MODEL = PROVIDER_MEDIA["openai"]?.ttsConfig?.defaultModel;
const VOICE_IDS = new Set(TTS_MODELS_CONFIG.openai.allVoices.map((voice) => voice.id));

function parseOpenAiModelVoice(model) {
  if (!model) return {};
  if (VOICE_IDS.has(model)) return { voiceId: model };
  const [modelId, voiceId, ...rest] = model.split("/");
  return rest.length ? {} : { modelId, voiceId };
}

export default {
  async synthesize(text, model, credentials, _audioFormat, { addedModel } = {}) {
    if (!credentials?.apiKey) throw new Error("No OpenAI API key configured");

    const { modelId: ttsModel = DEFAULT_TTS_MODEL, voiceId: voice = "alloy" } =
      addedModel ?? parseOpenAiModelVoice(model);

    const baseUrl = (credentials.baseUrl || "https://api.openai.com").replace(/\/+$/, "");
    const res = await fetch(`${baseUrl}/v1/audio/speech`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "Authorization": `Bearer ${credentials.apiKey}` },
      body: JSON.stringify({ model: ttsModel, voice, input: text }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `OpenAI TTS failed: ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    return { base64: Buffer.from(buf).toString("base64"), format: "mp3" };
  },
};
