import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { AI_PROVIDERS } from "@/shared/constants/providers.js";
import { handleTtsCore } from "open-sse/handlers/ttsCore.js";

const proxyFetch = vi.hoisted(() => vi.fn());
vi.mock("open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: proxyFetch,
}));

const audio = Buffer.alloc(2048, 7);
const base64 = audio.toString("base64");
const binary = (contentType) => () =>
  new Response(audio, { headers: { "Content-Type": contentType } });
const unlabelled = binary("application/octet-stream");
const json = (body) => () => Response.json(body);

const UPSTREAMS = {
  openai: { answer: unlabelled, format: "mp3" },
  openrouter: { answer: unlabelled, format: "mp3" },
  elevenlabs: { model: "eleven_v3/voice", answer: unlabelled, format: "mp3" },
  "selfhosted-tts": { answer: unlabelled, format: "mp3" },
  "ollama-local": { answer: unlabelled, format: "wav" },
  "fish-audio": { answer: unlabelled, format: "mp3" },
  nvidia: { answer: unlabelled, format: "wav" },
  cartesia: { answer: unlabelled, format: "mp3" },
  playht: { answer: unlabelled, format: "mp3" },
  coqui: { answer: unlabelled, format: "wav" },
  tortoise: { answer: unlabelled, format: "wav" },
  xai: { model: "grok-tts", answer: unlabelled, format: "mp3" },
  inworld: { answer: json({ audioContent: base64 }), format: "mp3" },
  minimax: { answer: json({ data: { audio: audio.toString("hex") } }), format: "mp3" },
  "minimax-cn": { answer: json({ data: { audio: audio.toString("hex") } }), format: "mp3" },
  "xiaomi-mimo": {
    answer: json({ choices: [{ message: { audio: { data: base64 } } }] }),
    format: "wav",
  },
  gemini: {
    answer: json({ candidates: [{ content: { parts: [{ inlineData: { data: base64 } }] } }] }),
    format: "wav",
  },
};
const ALWAYS_MP3_WITHOUT_A_SINGLE_UPSTREAM_CALL = ["google-tts", "edge-tts", "local-device"];
const NOT_SERVED_ON_THIS_ROUTE = ["aws-polly"];

function synthesize({ provider, model = "", answer, responseFormat = "json", options = {} }) {
  const upstream = vi.fn(async () => answer());
  vi.stubGlobal("fetch", upstream);
  proxyFetch.mockImplementation(upstream);
  return handleTtsCore({
    provider,
    model,
    input: "hi",
    credentials: { apiKey: "test-key" },
    responseFormat,
    options,
  }).then((result) => ({ result, upstream }));
}

afterEach(() => vi.unstubAllGlobals());

describe("a JSON speech answer names the audio's format", () => {
  it("covers every provider that serves speech", () => {
    const covered = [
      ...Object.keys(UPSTREAMS),
      ...ALWAYS_MP3_WITHOUT_A_SINGLE_UPSTREAM_CALL,
      ...NOT_SERVED_ON_THIS_ROUTE,
    ];
    const speechProviders = Object.values(AI_PROVIDERS)
      .filter((p) => p.serviceKinds?.includes("tts"))
      .map((p) => p.id);
    expect(new Set(covered)).toEqual(new Set(speechProviders));
  });

  it.each(Object.entries(UPSTREAMS))("%s", async (provider, { model, answer, format }) => {
    const { result } = await synthesize({ provider, model, answer });

    expect(result.success, result.error).toBe(true);
    expect(await result.response.json()).toEqual({ audio: expect.any(String), format });
  });

  it("a self-hosted server is asked for mp3 and named by what it answers", async () => {
    const { result, upstream } = await synthesize({
      provider: "selfhosted-tts",
      answer: binary("audio/wav"),
    });

    expect(JSON.parse(upstream.mock.lastCall[1].body).response_format).toBe("mp3");
    expect(await result.response.json()).toEqual({ audio: base64, format: "wav" });
  });

  it("a short self-hosted answer is served as JSON just as it is as audio", async () => {
    const shortAudio = "\u0001short";
    const short = () => new Response(shortAudio);
    const asJson = await synthesize({ provider: "selfhosted-tts", answer: short });
    const asAudio = await synthesize({
      provider: "selfhosted-tts",
      answer: short,
      responseFormat: "mp3",
    });

    expect(asJson.result.success).toBe(true);
    const { audio: servedAsJson } = await asJson.result.response.json();
    expect(Buffer.from(servedAsJson, "base64").toString()).toBe(shortAudio);
    expect(await asAudio.result.response.text()).toBe(shortAudio);
  });

  it("Grok speech with timestamps keeps them and names the codec", async () => {
    const timestamps = { graph_chars: ["h"], graph_times: [0] };
    const { result } = await synthesize({
      provider: "xai",
      model: "grok-tts",
      answer: json({ audio: base64, timestamps }),
      options: { with_timestamps: true, output_format: { codec: "wav" } },
    });

    expect(await result.response.json()).toEqual({ audio: base64, timestamps, format: "wav" });
  });
});

it("a self-hosted server still gets and serves the audio format the client asked for", async () => {
  const { result, upstream } = await synthesize({
    provider: "selfhosted-tts",
    answer: unlabelled,
    responseFormat: "opus",
  });

  expect(JSON.parse(upstream.mock.lastCall[1].body).response_format).toBe("opus");
  expect(result.response.headers.get("content-type")).toBe("audio/opus");
  expect(Buffer.from(await result.response.arrayBuffer())).toEqual(audio);
});
