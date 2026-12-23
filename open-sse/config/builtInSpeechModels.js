import { PROVIDER_MEDIA } from "../providers/index.js";
import { getModelsByProviderId } from "./providerModels.js";
import { TTS_MODELS_CONFIG } from "./ttsModels.js";

export function builtInSpeechModels(provider) {
  return [
    ...getModelsByProviderId(provider).filter((m) => (m.kind || m.type) === "tts"),
    ...(PROVIDER_MEDIA[provider]?.ttsConfig?.models || []),
    ...(TTS_MODELS_CONFIG[provider]?.models || []),
  ];
}
