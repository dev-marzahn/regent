import { getModelsByProviderId } from "../../config/providerModels.js";
import { TTS_MODELS_CONFIG } from "../../config/ttsModels.js";
import { PROVIDER_MEDIA } from "../../providers/index.js";
import { matchLongestKnownModel } from "./_base.js";

const VOICE_ID_FORMS = {
  elevenlabs: /(?<=^(eleven_[^/]*\/)?)[A-Za-z0-9]{20}$/,
  cartesia: /(?<=^|\/)[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i,
  playht: /(?<=^|\/)s3:\/\/.*$/,
  "fish-audio": /(?<=^|\/)[0-9a-f]{32}$/i,
};

export function findVoiceId(provider, model) {
  return VOICE_ID_FORMS[provider]?.exec(model)?.[0];
}

export function builtInSpeechModels(provider) {
  return [
    ...getModelsByProviderId(provider).filter((m) => (m.kind || m.type) === "tts"),
    ...(PROVIDER_MEDIA[provider]?.ttsConfig?.models || []),
    ...(TTS_MODELS_CONFIG[provider]?.models || []),
  ];
}

function isBuiltInVoice(provider, id) {
  return Object.values(TTS_MODELS_CONFIG[provider]?.voices || {})
    .flat()
    .some((voice) => voice.id.toLowerCase() === id.toLowerCase());
}

export function findAddedModel(provider, model, addedIds) {
  const addedModels = addedIds.filter(
    (id) => !isBuiltInVoice(provider, id) && !findVoiceId(provider, id),
  );
  const builtIn = matchLongestKnownModel(model, builtInSpeechModels(provider));
  if (builtIn) return addedModels.includes(builtIn.modelId) ? builtIn : null;
  return matchLongestKnownModel(model, addedModels);
}
