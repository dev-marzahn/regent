import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

const { markUnavailable } = vi.hoisted(() => ({ markUnavailable: vi.fn() }));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false }),
  getCustomModels: async () => [],
}));
vi.mock("@/sse/services/auth.js", () => ({
  extractApiKey: vi.fn(),
  isValidApiKey: vi.fn(),
  getProviderCredentials: async () => ({ apiKey: "openrouter-test", connectionId: "connection" }),
  markAccountUnavailable: markUnavailable,
  clearAccountError: vi.fn(),
}));
vi.mock("@/sse/services/model.js", () => ({
  getModelInfo: async (id) => ({ provider: "openrouter", model: id.slice("openrouter/".length) }),
}));
vi.mock("@/sse/services/keyAccess.js", () => ({
  getKeyAccessContext: vi.fn(),
  enforceKeyAccessResolved: vi.fn(),
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_provider, credentials) => credentials,
}));
vi.mock("@/lib/network/connectionProxy.js", () => ({
  resolveConnectionProxyConfig: async () => ({}),
}));
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);

import { POST } from "@/app/api/v1/audio/transcriptions/route.js";
import { PROVIDER_MODELS } from "open-sse/config/providerModels.js";

const TRANSCRIPTIONS_URL = "https://openrouter.ai/api/v1/audio/transcriptions";
const USAGE = { seconds: 1.5, input_tokens: 12, output_tokens: 6, total_tokens: 18 };
const BILLING = { cost: 0.000125, is_byok: true, cost_details: { upstream_inference_cost: 0.01 } };
const TRANSCRIPT = { text: "Oh, you're back.", usage: USAGE };
const VERBOSE_TRANSCRIPT = {
  ...TRANSCRIPT,
  task: "transcribe",
  language: "en",
  duration: 1.5,
  segments: [{ id: 0, start: 0, end: 1.5, text: "Oh, you're back." }],
};
const upstream = vi.fn();

function withBilling(transcript) {
  return { ...transcript, usage: { ...transcript.usage, ...BILLING } };
}

function transcribe(model, fields = {}) {
  const body = new FormData();
  body.append("model", `openrouter/${model}`);
  body.append("file", new File([new Uint8Array([1, 2, 3])], "speech.wav", { type: "audio/wav" }));
  for (const [name, value] of Object.entries(fields)) body.append(name, value);
  return POST(new Request("http://router.test/v1/audio/transcriptions", { method: "POST", body }));
}

beforeEach(() => {
  markUnavailable.mockReset().mockResolvedValue({ shouldFallback: false });
  upstream.mockReset().mockImplementation(async () => Response.json(withBilling(TRANSCRIPT)));
  vi.stubGlobal("fetch", upstream);
});

afterEach(() => vi.unstubAllGlobals());

it.each(["assemblyai/universal-3-6-pro", "deepgram/nova-3"])(
  "lists %s as a speech-to-text model",
  (id) => {
    expect(PROVIDER_MODELS.openrouter).toContainEqual(expect.objectContaining({ id, kind: "stt" }));
  },
);

it.each(["assemblyai/universal-3-6-pro", "nvidia/nemotron-3.5-transcribe"])(
  "sends the recording to OpenRouter for %s",
  async (model) => {
    const response = await transcribe(model, { language: "en" });

    expect(response.status).toBe(200);
    expect((await response.json()).text).toBe(TRANSCRIPT.text);
    const [url, { headers, body }] = upstream.mock.calls[0];
    expect(url).toBe(TRANSCRIPTIONS_URL);
    expect(headers.Authorization).toBe("Bearer openrouter-test");
    expect(body.get("model")).toBe(model);
    expect(body.get("language")).toBe("en");
    expect(body.get("file").name).toBe("speech.wav");
  },
);

it.each([
  ["json", TRANSCRIPT],
  ["verbose_json", VERBOSE_TRANSCRIPT],
])(
  "returns the %s transcript and its usage without what it cost",
  async (responseFormat, transcript) => {
    upstream.mockImplementation(async () => Response.json(withBilling(transcript)));

    const response = await transcribe("deepgram/nova-3", { response_format: responseFormat });

    expect(upstream.mock.calls[0][1].body.get("response_format")).toBe(responseFormat);
    expect(await response.json()).toEqual(transcript);
  },
);

it.each(["Oh, you're back.", "1.0"])(
  "returns the plain text answer %s as it came",
  async (text) => {
    upstream.mockImplementation(
      async () => new Response(text, { headers: { "Content-Type": "text/plain" } }),
    );

    const response = await transcribe("deepgram/nova-3", { response_format: "text" });

    expect(response.headers.get("content-type")).toBe("text/plain");
    expect(await response.text()).toBe(text);
  },
);

it("returns OpenRouter's refusal", async () => {
  upstream.mockImplementation(async () =>
    Response.json({ error: { message: "Unsupported response_format" } }, { status: 400 }),
  );

  const response = await transcribe("deepgram/nova-3", { response_format: "srt" });

  expect(response.status).toBe(400);
  expect((await response.json()).error.message).toContain("Unsupported response_format");
});
