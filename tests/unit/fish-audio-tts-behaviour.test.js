import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AI_PROVIDERS } from "@/shared/constants/providers";
import { PROVIDER_MEDIA } from "../../open-sse/providers/index.js";
import { FORMAT_HANDLERS } from "../../open-sse/handlers/ttsProviders/genericFormats.js";

const AUDIO = new Uint8Array(256).fill(7);

function okResponse() {
  return {
    ok: true,
    status: 200,
    headers: new Headers({ "content-type": "audio/mpeg" }),
    arrayBuffer: async () => AUDIO.buffer,
  };
}

describe("Fish Audio TTS dispatch and request shaping", () => {
  const handler = FORMAT_HANDLERS["fish-audio"];
  let fetchMock;

  beforeEach(() => {
    fetchMock = vi.fn(async () => okResponse());
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const lastCall = () => {
    const [url, init] = fetchMock.mock.calls.at(-1);
    return { url, init, body: JSON.parse(init.body) };
  };

  it("wires Fish Audio through AI_PROVIDERS and PROVIDER_MEDIA to its format handler", () => {
    expect(PROVIDER_MEDIA["fish-audio"]?.ttsConfig?.baseUrl).toBe("https://api.fish.audio/v1/tts");
    expect(AI_PROVIDERS["fish-audio"]?.ttsConfig?.format).toBe("fish-audio");
    expect(typeof handler).toBe("function");
  });

  it("sends the model as an HTTP header, defaults to s2.1-pro-free, and maps voice to reference_id", async () => {
    const out = await handler({
      baseUrl: "https://api.fish.audio/v1/tts",
      apiKey: "sk-test",
      text: "xin chào",
      modelId: "s1",
      voiceId: "",
    });
    expect(out.format).toBe("mp3");
    expect(out.base64.length).toBeGreaterThan(0);

    const first = lastCall();
    expect(first.url).toBe("https://api.fish.audio/v1/tts");
    expect(first.init.headers.model).toBe("s1");
    expect(first.init.headers.Authorization).toBe("Bearer sk-test");
    expect(first.body).toEqual({ text: "xin chào", format: "mp3" });

    await handler({ baseUrl: "u", apiKey: "k", text: "t", modelId: "", voiceId: "voice-abc" });
    const second = lastCall();
    expect(second.init.headers.model).toBe("s2.1-pro-free");
    expect(second.body.reference_id).toBe("voice-abc");
  });

  it("surfaces upstream error messages", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        status: 402,
        text: async () => JSON.stringify({ message: "Insufficient credit" }),
      })),
    );

    await expect(
      handler({ baseUrl: "u", apiKey: "k", text: "t", modelId: "s1", voiceId: "" }),
    ).rejects.toThrow("Insufficient credit");
  });
});
