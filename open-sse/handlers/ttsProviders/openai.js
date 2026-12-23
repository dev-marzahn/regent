// OpenAI TTS — model format: "tts-model/voice"
import { TTS_MODELS_CONFIG } from "../../config/ttsModels.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { readAudioAsBase64, throwUpstreamError } from "./_base.js";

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
    if (!res.ok) await throwUpstreamError(res);
    return { base64: await readAudioAsBase64(res), format: "mp3" };
  },
};
