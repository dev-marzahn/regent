import { describe, it, expect, vi, beforeEach, afterEach } from "vite-plus/test";

vi.mock("@/lib/localDb", () => ({
  getApiKeys: vi.fn(async () => [{ key: "test-key", isActive: true }]),
}));
vi.mock("@/shared/constants/config", () => ({ UPDATER_CONFIG: { appPort: 20127 } }));
vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: vi.fn(async () => "cli-token"),
}));
vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

const { pingModelByKind } = await import("../../src/app/api/models/test/ping.js");
const { handleNonStreamingResponse } =
  await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
const { resolveClineModels, resolveClinepassModels } =
  await import("../../open-sse/services/clinepassModels.js");
const { saveRequestUsage } = await import("@/lib/usageDb.js");

const PING_BASE_URL = "http://127.0.0.1:20127";

describe("cline free-models {success,data} envelope", () => {
  let fetchMock;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function jsonResponse(obj) {
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify(obj),
      json: async () => obj,
    };
  }

  it.each([
    [
      "enveloped body for an opted-in provider",
      "cl/z-ai/glm-5.3-flash",
      { success: true, data: { choices: [{ message: { content: "OK" } }] } },
    ],
    ["bare body", "openai/gpt-4o", { choices: [{ message: { content: "Hello!" } }] }],
  ])("ping: %s resolves to ok", async (_label, model, body) => {
    fetchMock.mockResolvedValue(jsonResponse(body));
    const result = await pingModelByKind(model, "llm", PING_BASE_URL);
    expect(result.ok).toBe(true);
  });

  it("ping: enveloped reasoning-only response still soft-passes with note", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({
        success: true,
        data: {
          choices: [
            { finish_reason: "length", message: { content: "", reasoning: "The user said hi" } },
          ],
        },
      }),
    );
    const result = await pingModelByKind("cl/z-ai/glm-5.3-flash", "llm", PING_BASE_URL);
    expect(result.ok).toBe(true);
    expect(result.note).toMatch(/reasoning-only/);
  });

  it("ping: error envelope passes through without unwrap", async () => {
    const body = { error: "empty response content", success: false };
    fetchMock.mockResolvedValue({
      ok: false,
      status: 500,
      text: async () => JSON.stringify(body),
      json: async () => body,
    });
    const result = await pingModelByKind("cl/z-ai/glm-5.3-flash", "llm", PING_BASE_URL);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/empty response content/);
  });

  it("ping: does not unwrap for a provider that did not opt in", async () => {
    fetchMock.mockResolvedValue(
      jsonResponse({ success: true, data: { choices: [{ message: { content: "OK" } }] } }),
    );
    const result = await pingModelByKind("openai/gpt-4o", "llm", PING_BASE_URL);
    expect(result.ok).toBe(false);
    expect(result.error).toMatch(/no completion choices/i);
  });
});

describe("cline free-models envelope in nonStreamingHandler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function stubLogger() {
    return { logProviderResponse() {}, logConvertedResponse() {} };
  }

  function callHandler(payload, provider = "cline") {
    return handleNonStreamingResponse({
      providerResponse: new Response(JSON.stringify(payload), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      }),
      provider,
      model: "z-ai/glm-5.3-flash",
      sourceFormat: "openai",
      targetFormat: "openai",
      body: { stream: false },
      stream: false,
      translatedBody: null,
      finalBody: null,
      requestStartTime: Date.now(),
      connectionId: "c1",
      apiKey: "k",
      clientRawRequest: null,
      onRequestSuccess: () => {},
      reqLogger: stubLogger(),
      toolNameMap: null,
      customToolNames: null,
      trackDone: () => {},
      redact: (value) => value,
      appendLog: () => {},
      pxpipe: null,
      reqTag: "t",
      log: null,
    });
  }

  it.each([
    [
      "an enveloped body",
      {
        success: true,
        data: {
          choices: [{ message: { content: "Hi" } }],
          usage: { prompt_tokens: 5, completion_tokens: 2 },
        },
      },
      { prompt_tokens: 5, completion_tokens: 2 },
      true,
    ],
    [
      "a bare body",
      {
        choices: [{ message: { content: "Hi" } }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      },
      { prompt_tokens: 3, completion_tokens: 1 },
      false,
    ],
  ])(
    "delivers %s as plain choices with usage extracted",
    async (_label, payload, usage, enveloped) => {
      const result = await callHandler(payload);
      expect(result.success).toBe(true);
      const body = await result.response.json();
      expect(body.choices[0].message.content).toBe("Hi");
      expect(body.usage.prompt_tokens).toBe(usage.prompt_tokens);
      if (enveloped) expect(body.success).toBeUndefined();
      expect(saveRequestUsage).toHaveBeenCalledTimes(1);
      expect(saveRequestUsage.mock.calls[0][0].tokens).toMatchObject(usage);
    },
  );

  it("leaves an enveloped body untouched for a provider that did not opt in", async () => {
    const result = await callHandler(
      { success: true, data: { choices: [{ message: { content: "Hi" } }] } },
      "openai",
    );
    const body = await result.response.json();
    expect(body.success).toBe(true);
    expect(body.data.choices[0].message.content).toBe("Hi");
    expect(body.choices).toBeUndefined();
  });
});

describe("cline /api/v1/models aggregation (resolveClineModels vs resolveClinepassModels)", () => {
  const API_RESPONSE = [
    { id: "cline-pass/deepseek-v4-flash", name: "DeepSeek V4 Flash" },
    { id: "cline-pass/glm-5.2", name: "GLM-5.2" },
    { id: "z-ai/glm-5.3-flash", name: "GLM-5.3 Flash" },
    { id: "z-ai/deepseek-v4-flash", name: "DeepSeek V4 Flash (Free)" },
  ];

  let fetchMock;

  beforeEach(() => {
    fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it.each([
    ["bare", API_RESPONSE],
    ["enveloped", { success: true, data: API_RESPONSE }],
  ])(
    "resolveClineModels returns all models with id and name from a %s payload",
    async (_label, payload) => {
      fetchMock.mockResolvedValue({ ok: true, json: async () => payload });
      const result = await resolveClineModels({ accessToken: "test-token" });
      expect(result.models).toEqual(API_RESPONSE);
    },
  );

  it("resolveClinepassModels returns only cline-pass/ models", async () => {
    fetchMock.mockResolvedValue({ ok: true, json: async () => API_RESPONSE });
    const result = await resolveClinepassModels({ accessToken: "test-token" });
    expect(result.models.map((m) => m.id)).toEqual([
      "cline-pass/deepseek-v4-flash",
      "cline-pass/glm-5.2",
    ]);
  });

  it("resolveClineModels returns null when there is no token", async () => {
    expect(await resolveClineModels({})).toBeNull();
  });

  it("resolveClineModels returns null on fetch error", async () => {
    fetchMock.mockRejectedValue(new Error("network error"));
    expect(await resolveClineModels({ accessToken: "test-token" })).toBeNull();
  });
});
