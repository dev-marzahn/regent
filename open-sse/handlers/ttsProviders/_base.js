// Shared TTS helpers
import { Buffer } from "node:buffer";

export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";

// Convert upstream Response (binary audio) to { base64, format }
export async function responseToBase64(res, defaultFormat = "mp3") {
  const buf = await res.arrayBuffer();
  if (buf.byteLength < 100) throw new Error("Upstream returned empty audio");
  return { base64: Buffer.from(buf).toString("base64"), format: audioFormatOf(res, defaultFormat) };
}

export function audioFormatOf(res, defaultFormat) {
  const ctype = res.headers.get("content-type") || "";
  if (ctype.includes("wav")) return "wav";
  if (ctype.includes("mpeg") || ctype.includes("mp3")) return "mp3";
  if (ctype.includes("ogg")) return "ogg";
  if (ctype.includes("pcm")) return "pcm";
  return defaultFormat;
}

export async function throwUpstreamError(res) {
  const text = await res.text().catch(() => "");
  let msg = `Upstream error (${res.status})`;
  try {
    const parsed = JSON.parse(text);
    msg = parsed?.error?.message || parsed?.message || parsed?.detail?.message || (typeof parsed?.detail === "string" ? parsed.detail : null) || text || msg;
  } catch { msg = text || msg; }
  throw new Error(msg);
}

export function matchLongestKnownModel(model, knownModels) {
  const longestFirst = knownModels.map((m) => m.id || m).filter(Boolean).sort((a, b) => b.length - a.length);
  for (const id of longestFirst) {
    if (model === id) return { modelId: id };
    if (model?.startsWith(`${id}/`)) return { modelId: id, voiceId: model.slice(id.length + 1) };
  }
  return null;
}

// Parse `model` string as "modelId/voiceId" — match against known model list (longest prefix wins)
export function parseModelVoice(model, defaultModel = "", defaultVoice = "", knownModels = [], voiceIdInModel) {
  if (!model) return { modelId: defaultModel, voiceId: defaultVoice };
  const known = matchLongestKnownModel(model, knownModels);
  if (known) return { voiceId: defaultVoice, ...known };
  const lastPart = voiceIdInModel ?? model.slice(model.lastIndexOf("/") + 1);
  const modelId = model.slice(0, -(lastPart.length + 1));
  if (modelId) return { modelId, voiceId: lastPart };
  return { modelId: defaultModel || model, voiceId: defaultVoice || model };
}
