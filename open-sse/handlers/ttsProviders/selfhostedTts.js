// Self-hosted OpenAI-compatible TTS — POST {baseUrl}/v1/audio/speech.
//
// A SPECIAL_ADAPTER rather than a genericFormats handler on purpose: the generic
// dispatcher resolves baseUrl from the static registry entry
// (`synthesizeViaConfig` reads `cfg.baseUrl`) and never looks at the connection,
// which is exactly the limitation this provider exists to lift.
import { Buffer } from "node:buffer";
import { audioFormatOf } from "./_base.js";

const DEFAULT_BASE_URL = "http://localhost:8880";
const DEFAULT_MODEL = "kokoro";
const DEFAULT_VOICE = "af_heart";
const DEFAULT_FORMAT = "mp3";

function parseSelfhostedModelVoice(model) {
  const [modelId, ...rest] = String(model ?? "").split("/").filter(Boolean);
  return rest.length ? { modelId, voiceId: rest.join("/") } : { modelId };
}

export default {
  async synthesize(text, model, credentials, audioFormat, { addedModel } = {}) {
    // Accept either providerSpecificData.baseUrl (how the custom embedding and
    // STT providers carry it) or a bare credentials.baseUrl (how the OpenAI TTS
    // adapter does), so a connection configured either way works.
    const raw = credentials?.providerSpecificData?.baseUrl || credentials?.baseUrl || DEFAULT_BASE_URL;
    // Tolerate a baseUrl given as the full endpoint or with a trailing /v1 —
    // both are natural things to paste, and silently double-appending the path
    // would 404 with nothing pointing at the cause.
    const base = String(raw)
      .replace(/\/+$/, "")
      .replace(/\/v1\/audio\/speech$/, "")
      .replace(/\/v1$/, "");

    // The provider prefix is already stripped by getModelInfo, so `model` here is
    // "kokoro" or "kokoro/af_heart" — NOT "selfhosted-tts/...".
    const { modelId: ttsModel = DEFAULT_MODEL, voiceId: voice = DEFAULT_VOICE } =
      addedModel ?? parseSelfhostedModelVoice(model);

    const res = await fetch(`${base}/v1/audio/speech`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(credentials?.apiKey ? { Authorization: `Bearer ${credentials.apiKey}` } : {}),
      },
      body: JSON.stringify({
        model: ttsModel,
        voice,
        input: text,
        response_format: audioFormat ?? DEFAULT_FORMAT,
      }),
    });
    if (!res.ok) {
      const err = await res.json().catch(() => ({}));
      throw new Error(err?.error?.message || `Self-hosted TTS failed: ${res.status}`);
    }
    const buf = await res.arrayBuffer();
    const format = audioFormat ?? audioFormatOf(res, DEFAULT_FORMAT);
    return { base64: Buffer.from(buf).toString("base64"), format };
  },
};
