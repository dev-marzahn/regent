import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { fetchElevenLabsModels, handleTtsCore } from "../../open-sse/handlers/ttsCore.js";

const AUDIO = Buffer.alloc(2048, 1);
let fetchMock;

function mockAudio() {
  fetchMock.mockResolvedValueOnce(
    new Response(AUDIO, { status: 200, headers: { "Content-Type": "audio/mpeg" } }),
  );
}

async function synth(extra = {}) {
  mockAudio();
  const result = await handleTtsCore({
    provider: "elevenlabs",
    model: "eleven_v4/voice123",
    input: "Hello",
    credentials: { apiKey: "test-key" },
    ...extra,
  });
  const [url, init] = fetchMock.mock.calls[0];
  return { result, url: new URL(url), init, sent: JSON.parse(init.body) };
}

beforeEach(() => {
  fetchMock = vi.fn();
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("ElevenLabs TTS", () => {
  it("sends model_id and voice, and does not force voice_settings", async () => {
    const { result, url, init, sent } = await synth();
    expect(result.success).toBe(true);
    expect(url.pathname).toBe("/v1/text-to-speech/voice123");
    expect(url.searchParams.get("output_format")).toBe("mp3_44100_128");
    expect(init.headers["xi-api-key"]).toBe("test-key");
    expect(sent).toEqual({ text: "Hello", model_id: "eleven_v4" });
  });

  it("falls back to flash v2.5 when only a voice id is given", async () => {
    const { sent, url } = await synth({ model: "voice123" });
    expect(sent.model_id).toBe("eleven_flash_v2_5");
    expect(url.pathname).toBe("/v1/text-to-speech/voice123");
  });

  it.each([
    ["opus", "opus_48000_128", "audio/opus"],
    ["wav", "wav_24000", "audio/wav"],
    ["pcm", "pcm_24000", "audio/pcm"],
    ["json", "mp3_44100_128", "application/json"],
  ])("maps response_format %s to output_format %s", async (fmt, param, contentType) => {
    const { result, url } = await synth({ responseFormat: fmt });
    expect(url.searchParams.get("output_format")).toBe(param);
    expect(result.response.headers.get("Content-Type")).toBe(contentType);
  });

  it("maps language to language_code", async () => {
    const { sent } = await synth({ language: "ja" });
    expect(sent.language_code).toBe("ja");
  });

  it("passes only whitelisted ElevenLabs fields through", async () => {
    const { sent } = await synth({
      options: {
        model: "ignored",
        input: "ignored",
        voice_settings: { speed: 1.1, stability: 0.3 },
        seed: 7,
        apply_text_normalization: "on",
        previous_text: "Before",
      },
    });
    expect(sent).toEqual({
      text: "Hello",
      model_id: "eleven_v4",
      voice_settings: { speed: 1.1, stability: 0.3 },
      seed: 7,
      apply_text_normalization: "on",
      previous_text: "Before",
    });
  });

  it("surfaces the ElevenLabs error message", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: { message: "bad voice" } }), { status: 400 }),
    );
    const result = await handleTtsCore({
      provider: "elevenlabs",
      model: "eleven_v4/x",
      input: "Hello",
      credentials: { apiKey: "k" },
    });
    expect(result.success).toBe(false);
    expect(result.error).toContain("bad voice");
  });

  it("reads the OpenAI-style voice field when the model carries no voice and prefers the model voice", async () => {
    const fromOption = await synth({ model: "eleven_v4", options: { voice: "voiceABC" } });
    expect(fromOption.url.pathname).toBe("/v1/text-to-speech/voiceABC");
    expect(fromOption.sent.model_id).toBe("eleven_v4");

    fetchMock.mockReset();
    const fromModel = await synth({ model: "eleven_v4/inModel", options: { voice: "voiceABC" } });
    expect(fromModel.url.pathname).toBe("/v1/text-to-speech/inModel");

    fetchMock.mockReset();
    const bareVoice = await synth({ model: "voice123", options: { voice: "alloy" } });
    expect(bareVoice.url.pathname).toBe("/v1/text-to-speech/voice123");
    expect(bareVoice.sent.model_id).toBe("eleven_flash_v2_5");
  });

  it("reports request faults (bad voice) as 400 and passes other statuses through", async () => {
    fetchMock.mockResolvedValueOnce(
      new Response(JSON.stringify({ detail: { message: "voice not found" } }), { status: 404 }),
    );
    const bad = await handleTtsCore({
      provider: "elevenlabs",
      model: "eleven_v4/x",
      input: "Hi",
      credentials: { apiKey: "k" },
    });
    expect(bad.status).toBe(400);

    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 401 }));
    const auth = await handleTtsCore({
      provider: "elevenlabs",
      model: "eleven_v4/x",
      input: "Hi",
      credentials: { apiKey: "k" },
    });
    expect(auth.status).toBe(401);
  });
});

describe("ElevenLabs live model list", () => {
  const apiModels = [
    { model_id: "eleven_v4", name: "Eleven v4", can_do_text_to_speech: true },
    { model_id: "eleven_multilingual_sts_v2", name: "STS", can_do_text_to_speech: false },
    {
      model_id: "eleven_alpha",
      name: "Alpha",
      can_do_text_to_speech: true,
      requires_alpha_access: true,
    },
    { model_id: "eleven_flash_v2_5", can_do_text_to_speech: true },
  ];

  it("keeps usable TTS models, authenticates, and caches per key", async () => {
    fetchMock.mockResolvedValue(new Response(JSON.stringify(apiModels), { status: 200 }));
    const models = await fetchElevenLabsModels("live-key-1");
    expect(models).toEqual([
      { id: "eleven_v4", name: "Eleven v4", type: "tts" },
      { id: "eleven_flash_v2_5", name: "eleven_flash_v2_5", type: "tts" },
    ]);
    expect(fetchMock.mock.calls[0][0]).toBe("https://api.elevenlabs.io/v1/models");
    expect(fetchMock.mock.calls[0][1].headers["xi-api-key"]).toBe("live-key-1");

    await fetchElevenLabsModels("live-key-1");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("requires a key and throws on upstream errors", async () => {
    await expect(fetchElevenLabsModels("")).rejects.toThrow("API key required");
    fetchMock.mockResolvedValueOnce(new Response("{}", { status: 401 }));
    await expect(fetchElevenLabsModels("bad-key")).rejects.toThrow("401");
  });
});
