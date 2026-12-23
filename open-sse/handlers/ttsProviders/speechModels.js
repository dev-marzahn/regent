import { builtInSpeechModels } from "../../config/builtInSpeechModels.js";
import { TTS_MODELS_CONFIG } from "../../config/ttsModels.js";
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
