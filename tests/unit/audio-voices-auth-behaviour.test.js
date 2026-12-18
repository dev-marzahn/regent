import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({ edge: vi.fn(), local: vi.fn(), eleven: vi.fn() }));
vi.mock("open-sse/handlers/ttsCore.js", () => ({
  VOICE_FETCHERS: { "edge-tts": mocks.edge, "local-device": mocks.local, elevenlabs: mocks.eleven },
}));
vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireLogin: true }),
  checkApiKey: async (key) => ({ valid: key === "valid-router-key" }),
}));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: async () => "internal-cli-key",
}));
vi.mock("@/lib/auth/dashboardSession", () => ({ verifyDashboardAuthToken: async () => false }));

import { proxy } from "@/dashboardGuard.js";
import { GET as publicVoices } from "@/app/api/v1/audio/voices/route.js";
import { GET as dashboardVoices } from "@/app/api/media-providers/tts/voices/route.js";

async function remoteVoices(query, key = "valid-router-key") {
  const request = new NextRequest(`https://router.example/v1/audio/voices?${query}`, {
    headers: key ? { Authorization: `Bearer ${key}` } : {},
  });
  const gate = await proxy(request);
  return gate.headers.get("x-middleware-next") === "1" ? publicVoices(request) : gate;
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.edge.mockResolvedValue([
    {
      ShortName: "zh-CN-XiaoxiaoNeural",
      FriendlyName: "Xiaoxiao",
      Locale: "zh-CN",
      Gender: "Female",
    },
    { ShortName: "en-US-JennyNeural", FriendlyName: "Jenny", Locale: "en-US", Gender: "Female" },
  ]);
  mocks.local.mockResolvedValue([
    {
      id: "local-voice",
      name: "Local",
      locale: "en_US",
      lang: "en",
      country: "US",
      gender: "Female",
    },
  ]);
  mocks.eleven.mockResolvedValue([
    { voice_id: "v1", name: "Example", labels: { language: "en", gender: "male" } },
  ]);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, options) => {
      const request = new NextRequest(url, options);
      const gate = await proxy(request);
      return gate.headers.get("x-middleware-next") === "1" ? dashboardVoices(request) : gate;
    }),
  );
});
afterEach(() => vi.unstubAllGlobals());

describe("public no-auth voice listing", () => {
  it.each([
    [
      "edge-tts filtered by lang",
      "provider=edge-tts&lang=zh",
      [
        {
          id: "zh-CN-XiaoxiaoNeural",
          name: "Xiaoxiao",
          lang: "zh",
          gender: "Female",
          model: "edge-tts/zh-CN-XiaoxiaoNeural",
        },
      ],
    ],
    [
      "edge-tts all languages",
      "provider=edge-tts",
      [
        {
          id: "zh-CN-XiaoxiaoNeural",
          name: "Xiaoxiao",
          lang: "zh",
          gender: "Female",
          model: "edge-tts/zh-CN-XiaoxiaoNeural",
        },
        {
          id: "en-US-JennyNeural",
          name: "Jenny",
          lang: "en",
          gender: "Female",
          model: "edge-tts/en-US-JennyNeural",
        },
      ],
    ],
    [
      "local-device filtered by lang",
      "provider=local-device&lang=en",
      [
        {
          id: "local-voice",
          name: "Local",
          lang: "en",
          gender: "Female",
          model: "local-device/local-voice",
        },
      ],
    ],
  ])(
    "lists %s with a router API key while dashboard login is required",
    async (_label, query, expected) => {
      const res = await remoteVoices(query);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({ object: "list", data: expected });
      expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    },
  );

  it("returns the voice provider's failure without turning it into a dashboard 401", async () => {
    mocks.edge.mockRejectedValueOnce(new Error("Edge voices unavailable"));
    const res = await remoteVoices("provider=edge-tts");
    expect(res.status).toBe(502);
    expect(await res.json()).toEqual({
      error: { message: "Edge voices unavailable", type: "server_error" },
    });
  });

  it("requires a valid API key for remote public requests", async () => {
    const res = await remoteVoices("provider=edge-tts", "invalid");
    expect(res.status).toBe(401);
    expect(mocks.edge).not.toHaveBeenCalled();
  });

  it("does not grant dashboard access to a router API key", async () => {
    const res = await proxy(
      new NextRequest("https://router.example/api/media-providers/tts/voices?provider=edge-tts", {
        headers: { Authorization: "Bearer valid-router-key" },
      }),
    );
    expect(res.status).toBe(401);
  });

  it("keeps the dashboard voice shape and ElevenLabs API-key forwarding", async () => {
    const localRes = await dashboardVoices(
      new Request(
        "https://router.example/api/media-providers/tts/voices?provider=local-device&lang=en",
      ),
    );
    expect(localRes.status).toBe(200);
    const localBody = await localRes.json();
    expect(localBody.voices[0]).toMatchObject({
      id: "local-voice",
      locale: "en-US",
      countryName: "United States",
      langName: "English",
    });
    expect(localBody.byLang.en.voices).toEqual(localBody.voices);
    expect(localBody.languages[0].code).toBe("en");

    const elevenRes = await dashboardVoices(
      new Request(
        "https://router.example/api/media-providers/tts/voices?provider=elevenlabs&apiKey=eleven-key",
      ),
    );
    expect(elevenRes.status).toBe(200);
    expect((await elevenRes.json()).voices[0]).toMatchObject({
      id: "v1",
      name: "Example",
      lang: "en",
    });
    expect(mocks.eleven).toHaveBeenCalledWith("eleven-key");
  });
});
