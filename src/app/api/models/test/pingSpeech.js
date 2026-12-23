import { MODEL_TEST_HEADER } from "@/sse/services/addedModels.js";

const MAX_DETAIL_LENGTH = 240;

async function errorMessageOf(res) {
  const { error } = await res.json().catch(() => ({}));
  const detail = error?.message ?? error;
  return typeof detail === "string" ? `: ${detail.slice(0, MAX_DETAIL_LENGTH)}` : "";
}

export async function pingSpeechModel(model, baseUrl, headers) {
  const start = Date.now();
  const res = await fetch(`${baseUrl}/api/v1/audio/speech`, {
    method: "POST",
    headers: { ...headers, [MODEL_TEST_HEADER]: "1" },
    body: JSON.stringify({ model, input: "Hello" }),
    signal: AbortSignal.timeout(15000),
  });
  let error = null;
  if (res.ok) {
    await res.arrayBuffer();
  } else {
    error = `HTTP ${res.status}${await errorMessageOf(res)}`;
  }
  return { ok: res.ok, latencyMs: Date.now() - start, error, status: res.status };
}
