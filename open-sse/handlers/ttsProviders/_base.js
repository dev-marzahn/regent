// Shared TTS helpers
import { Buffer } from "node:buffer";

export const UA = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/146.0.0.0 Safari/537.36";

const ENOUGH_BYTES_TO_TELL_AUDIO = 512;
const CONTROL_CHARACTER = /(?![\t\n\f\r])\p{Cc}/u;

function isText(bytes) {
  try {
    return !CONTROL_CHARACTER.test(new TextDecoder("utf-8", { fatal: true }).decode(bytes, { stream: true }));
  } catch {
    return false;
  }
}

export async function holdsAudio(res) {
  const reader = res.clone().body?.getReader();
  if (!reader) return false;
  let start = Buffer.alloc(0);
  try {
    while (start.length < ENOUGH_BYTES_TO_TELL_AUDIO) {
      const { value, done } = await reader.read();
      if (done) return false;
      start = Buffer.concat([start, value]);
      if (!isText(start)) return true;
    }
    return false;
  } finally {
    reader.cancel().catch(() => {});
  }
}

export async function requireAudio(res) {
  if (await holdsAudio(res)) return;
  const reason = providerMessageIn(await res.text());
  throw new Error(`Provider returned no audio${reason ? `: ${reason}` : ""}`);
}

export async function readAudioAsBase64(res, { minBytes = 1 } = {}) {
  await requireAudio(res);
  const audio = Buffer.from(await res.arrayBuffer());
  if (audio.length < minBytes) throw new Error("Upstream returned empty audio");
  return audio.toString("base64");
}

export async function responseToBase64(res, defaultFormat = "mp3") {
  return { base64: await readAudioAsBase64(res, { minBytes: 100 }), format: audioFormatOf(res, defaultFormat) };
}

export function audioFormatOf(res, defaultFormat) {
  const ctype = res.headers.get("content-type") || "";
  if (ctype.includes("wav")) return "wav";
  if (ctype.includes("mpeg") || ctype.includes("mp3")) return "mp3";
  if (ctype.includes("ogg")) return "ogg";
  if (ctype.includes("pcm")) return "pcm";
  return defaultFormat;
}

const WEB_PAGE = /^\s*</;

function providerMessageIn(text) {
  if (WEB_PAGE.test(text)) return "";
  try {
    const { error, message, detail, base_resp: minimax } = JSON.parse(text);
    const candidates = [error?.message, message, detail?.message, minimax?.status_msg, error, detail];
    return candidates.find((candidate) => candidate && typeof candidate === "string") ?? text;
  } catch {
    return text.trim();
  }
}

export async function throwUpstreamError(res) {
  const text = await res.text().catch(() => "");
  const message = providerMessageIn(text) || `Upstream error (${res.status})`;
  throw Object.assign(new Error(message), { status: res.status });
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
