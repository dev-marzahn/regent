import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const db = vi.hoisted(() => ({
  getProviderConnections: vi.fn(async () => []),
  getCombos: vi.fn(async () => []),
  getCustomModels: vi.fn(async () => []),
  getModelAliases: vi.fn(async () => ({})),
  getDisabledModels: vi.fn(async () => ({})),
}));

vi.mock("open-sse/services/opencodeModels.js", () => ({
  createOpencodeFreeModelsResolver: () => async () => ({
    models: [{ id: "big-pickle", name: "Big Pickle" }],
  }),
}));
vi.mock("@/lib/localDb", () => db);
vi.mock("@/lib/disabledModelsDb", () => ({
  getDisabledModels: db.getDisabledModels,
}));
vi.mock("@/sse/services/keyAccess.js", () => ({
  getKeyAccessContext: vi.fn(async () => ({ restricted: false })),
  filterModelsListForKey: vi.fn(async (_ctx, models) => models),
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: vi.fn(async () => ({})),
}));

const modelsRoute = await import("../../src/app/api/v1/models/route.js");
const modelKindRoute = await import("../../src/app/api/v1/models/[...model]/route.js");

function kindParams(segments) {
  return { params: Promise.resolve({ model: segments }) };
}

describe("/v1/models and /v1/models/{kind} routes", () => {
  beforeEach(() => {
    db.getProviderConnections.mockResolvedValue([]);
    db.getCombos.mockResolvedValue([]);
    db.getCustomModels.mockResolvedValue([]);
    db.getModelAliases.mockResolvedValue({});
    db.getDisabledModels.mockResolvedValue({});
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("lists LLM models, combos, aliases, and kind-filtered catalogs across both routes", async () => {
    db.getProviderConnections.mockResolvedValue([
      {
        id: "conn-openai",
        provider: "openai",
        isActive: true,
        providerSpecificData: {
          enabledModels: ["openai/gpt-5", "text-embedding-3-small", "gpt-image-1", "tts-1"],
        },
      },
      {
        id: "conn-exa",
        provider: "exa",
        isActive: true,
        providerSpecificData: {},
      },
    ]);
    db.getCombos.mockResolvedValue([
      { name: "chat-combo", models: ["openai/gpt-5"] },
      { name: "search-combo", kind: "webSearch", models: ["exa/search"] },
    ]);
    db.getModelAliases.mockResolvedValue({
      fast: "openai/gpt-4o-mini",
      invalid: "no-slash",
    });
    db.getCustomModels.mockResolvedValue([
      { providerAlias: "openai", id: "my-stt", type: "stt" },
      { providerAlias: "openai", id: "my-ocr", type: "imageToText" },
    ]);

    const llmRes = await modelsRoute.GET(new Request("http://localhost/v1/models"));
    expect(llmRes.status).toBe(200);
    const llmModels = (await llmRes.json()).data;
    expect(llmModels.map((m) => m.id)).toEqual([
      "chat-combo",
      "openai/gpt-5",
      "openai/my-ocr",
      "openai/gpt-4o-mini",
      "mmf/mimo-auto",
      "oc/big-pickle",
    ]);
    expect(llmModels[1]).toEqual({
      id: "openai/gpt-5",
      object: "model",
      owned_by: "openai",
      name: "OpenAI: GPT-5",
      capabilities: {
        vision: true,
        pdf: false,
        audioInput: false,
        videoInput: false,
        imageOutput: false,
        audioOutput: false,
        search: true,
        tools: true,
        reasoning: true,
        thinkingFormat: "openai",
        thinkingCanDisable: true,
        thinkingRange: null,
        thinkingEffortSupported: false,
        contextWindow: 400000,
        maxOutput: 128000,
      },
      context_length: 400000,
      max_completion_tokens: 128000,
      thinking_levels: ["none", "minimal", "low", "medium", "high", "xhigh"],
    });

    const imageRes = await modelKindRoute.GET(
      new Request("http://localhost/v1/models/image"),
      kindParams(["image"]),
    );
    expect((await imageRes.json()).data.map((m) => m.id)).toEqual(["openai/gpt-image-1"]);

    const ttsRes = await modelKindRoute.GET(
      new Request("http://localhost/v1/models/tts"),
      kindParams(["tts"]),
    );
    expect((await ttsRes.json()).data.map((m) => m.id)).toEqual(["openai/tts-1"]);

    const sttRes = await modelKindRoute.GET(
      new Request("http://localhost/v1/models/stt"),
      kindParams(["stt"]),
    );
    expect((await sttRes.json()).data.map((m) => m.id)).toEqual(["openai/my-stt"]);

    const imageToTextRes = await modelKindRoute.GET(
      new Request("http://localhost/v1/models/image-to-text"),
      kindParams(["image-to-text"]),
    );
    expect((await imageToTextRes.json()).data.map((m) => m.id)).toEqual(["openai/my-ocr"]);

    const embRes = await modelKindRoute.GET(
      new Request("http://localhost/v1/models/embedding"),
      kindParams(["embedding"]),
    );
    expect((await embRes.json()).data.map((m) => m.id)).toEqual(["openai/text-embedding-3-small"]);

    const webRes = await modelKindRoute.GET(
      new Request("http://localhost/v1/models/web"),
      kindParams(["web"]),
    );
    const webData = (await webRes.json()).data;
    expect(webData).toEqual([
      { id: "search-combo", object: "model", kind: "webSearch", owned_by: "combo" },
      {
        id: "exa/search",
        object: "model",
        kind: "webSearch",
        owned_by: "exa",
        searchTypes: ["web", "news"],
      },
      { id: "exa/fetch", object: "model", kind: "webFetch", owned_by: "exa" },
      {
        id: "openai/search",
        object: "model",
        kind: "webSearch",
        owned_by: "openai",
        searchTypes: ["web"],
      },
    ]);
  });

  it("falls back to static models and LLM custom models when no active connections exist", async () => {
    db.getCustomModels.mockResolvedValue([
      { providerAlias: "openai", id: "custom-llm", type: "llm" },
      { providerAlias: "openai", id: "custom-img", type: "image" },
    ]);

    const res = await modelsRoute.GET(new Request("http://localhost/v1/models"));
    const ids = (await res.json()).data.map((m) => m.id);
    expect(ids).toContain("openai/custom-llm");
    expect(ids).not.toContain("openai/custom-img");
  });

  it("discovers models dynamically for compatible providers and skips when loop header is set", async () => {
    db.getProviderConnections.mockResolvedValue([
      {
        id: "conn-oai-compat",
        provider: "openai-compatible-chat-1",
        apiKey: "sk-oai",
        isActive: true,
        providerSpecificData: {
          prefix: "oai-compat",
          baseUrl: "https://compat-oai.example/v1/",
        },
      },
      {
        id: "conn-ant-compat",
        provider: "anthropic-compatible-1",
        apiKey: "sk-ant",
        isActive: true,
        providerSpecificData: {
          prefix: "ant-compat",
          baseUrl: "https://compat-ant.example/v1",
        },
      },
    ]);

    const fetchMock = vi.fn(async (url) => {
      if (url === "https://compat-oai.example/v1/models") {
        return Response.json({ data: [{ id: "oai-compat/llama-3" }] });
      }
      if (url === "https://compat-ant.example/v1/models") {
        return Response.json([{ id: "claude-compat-1" }]);
      }
      return new Response("not found", { status: 404 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const dynamicRes = await modelsRoute.GET(new Request("http://localhost/v1/models"));
    const dynamicIds = (await dynamicRes.json()).data.map((m) => m.id);
    expect(dynamicIds).toEqual([
      "oai-compat/llama-3",
      "ant-compat/claude-compat-1",
      "mmf/mimo-auto",
      "oc/big-pickle",
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockClear();
    const loopRes = await modelsRoute.GET(
      new Request("http://localhost/v1/models", {
        headers: { "x-9r-internal-models-fetch": "1" },
      }),
    );
    const loopIds = (await loopRes.json()).data.map((m) => m.id);
    expect(loopIds).not.toContain("oai-compat/llama-3");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("handles CORS preflight on both model routes", async () => {
    const res1 = await modelsRoute.OPTIONS();
    const res2 = await modelKindRoute.OPTIONS();
    expect(res1.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res2.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });
});
