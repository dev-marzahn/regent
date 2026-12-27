import { afterAll, afterEach, describe, it, expect, vi, beforeEach } from "vite-plus/test";
import * as fc from "fast-check";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const fx = vi.hoisted(() => ({
  combos: [{ id: "c1", name: "Main", models: ["openai/model-a", "openai/model-b"] }],
  keys: {},
}));
const mocks = vi.hoisted(() => ({
  getProviderCredentials: vi.fn(),
  handleChatCore: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false, comboStrategy: "fallback" }),
  getModelAliases: async () => ({}),
  getComboByName: async (name) => fx.combos.find((c) => c.name === name) || null,
  getProviderNodes: async () => [],
  getCombos: async () => fx.combos,
  getProviderConnections: async () => [],
  getProviderConnectionById: async () => null,
  getCustomModels: async () => [],
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => fx.combos }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({
  getApiKeyByKey: async (k) => fx.keys[k] || null,
}));
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("@/sse/services/auth.js", async (importOriginal) => ({
  getProviderCredentials: mocks.getProviderCredentials,
  markAccountUnavailable: vi.fn(async () => ({ shouldFallback: false })),
  clearAccountError: vi.fn(),
  extractApiKey: (await importOriginal()).extractApiKey,
  isValidApiKey: async () => true,
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_p, c) => c,
  updateProviderCredentials: vi.fn(),
}));
vi.mock("open-sse/handlers/chatCore.js", () => ({ handleChatCore: mocks.handleChatCore }));

const { handleChat } = await import("../../src/sse/handlers/chat.js");
const { handleEmbeddings } = await import("../../src/sse/handlers/embeddings.js");
const { handleImageGeneration } = await import("../../src/sse/handlers/imageGeneration.js");
const { handleTts } = await import("../../src/sse/handlers/tts.js");
const { handleStt } = await import("../../src/sse/handlers/stt.js");
const { handleVideoCreate } = await import("../../src/sse/handlers/videoGeneration.js");
const { handleSearch } = await import("../../src/sse/handlers/search.js");
const { handleFetch } = await import("../../src/sse/handlers/fetch.js");
const { handleSystemone } = await import("../../src/sse/handlers/systemone.js");
const geminiRoute = await import("../../src/app/api/v1beta/models/[...path]/route.js");
const modelsRoute = await import("../../src/app/api/v1/models/route.js");
const modelsKindRoute = await import("../../src/app/api/v1/models/[...model]/route.js");
const keyAccess = await import("../../src/sse/services/keyAccess.js");
const { KEY_ACCESS_COMBO_OWNER, KEY_ACCESS_PROVIDER_AS_MODEL_KINDS, keyAccessDeniedMessage } =
  await import("../../src/shared/constants/keyAccess.js");

const enc = new TextEncoder();
const sse = (frames) =>
  new Response(
    new ReadableStream({
      start(c) {
        for (const f of frames) c.enqueue(enc.encode(f));
        c.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
const ROLE = `data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n`;
const CONTENT = (t) =>
  `data: {"id":"x","choices":[{"index":0,"delta":{"content":"${t}"},"finish_reason":null}]}\n\n`;
const DONE = `data: [DONE]\n\n`;

const auth = (k) => (k ? { Authorization: `Bearer ${k}` } : {});
const post = (path, body, k, extra = {}) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "Content-Type": "application/json", ...auth(k), ...extra },
    body: JSON.stringify(body),
  });

afterAll(settleRequestBackgroundWork);

beforeEach(() => {
  vi.clearAllMocks();
  fx.keys = {
    "sk-open": { id: "o", name: "open", isActive: true, access: { restricted: false, allow: [] } },
    "sk-combo": {
      id: "c",
      name: "combo",
      isActive: true,
      access: { restricted: true, allow: ["Main"] },
    },
    "sk-b": {
      id: "b",
      name: "b",
      isActive: true,
      access: { restricted: true, allow: ["openai/model-b"] },
    },
    "sk-empty": { id: "e", name: "empty", isActive: true, access: { restricted: true, allow: [] } },
    "sk-media": {
      id: "m",
      name: "media",
      isActive: true,
      access: {
        restricted: true,
        allow: [
          "openai/text-embedding-3-small",
          "openai/dall-e-3",
          "openai/tts-1",
          "openai/whisper-1",
          "xai/grok-imagine-video",
          "tavily",
          "openai/gpt-4o",
          "gemini/gemini-2.5-flash-preview-tts",
        ],
      },
    },
  };
  mocks.getProviderCredentials.mockResolvedValue(null);
  mocks.handleChatCore.mockImplementation(async ({ modelInfo }) =>
    modelInfo.model === "model-a"
      ? {
          success: false,
          status: 500,
          error: "upstream error",
          response: new Response(JSON.stringify({ error: { message: "upstream error" } }), {
            status: 500,
            headers: { "Content-Type": "application/json" },
          }),
        }
      : { success: true, response: sse([ROLE, CONTENT(`from-${modelInfo.model}`), DONE]) },
  );
});

const POOL = [
  "openai/model-a",
  "openai/model-b",
  "openai/gpt-4o",
  "openai/text-embedding-3-small",
  "Main",
];
const ctxFor = (allow) => ({ keyId: "k", keyName: "k", allow, _sets: null });

describe("key access policy", () => {
  it("allows exactly the listed combos and models, whatever the casing of the list", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.subarray(POOL),
        fc.constantFrom(...POOL),
        fc.boolean(),
        async (listed, requested, upperCase) => {
          const allow = upperCase ? listed.map((entry) => entry.toUpperCase()) : listed;
          const response = await keyAccess.enforceKeyAccess(ctxFor(allow), requested);

          if (listed.includes(requested)) {
            expect(response).toBeNull();
          } else {
            expect(response.status).toBe(403);
            expect((await response.json()).error.message).toBe(keyAccessDeniedMessage(requested));
          }
        },
      ),
    );
  });

  it("never gates an unrestricted request", async () => {
    await fc.assert(
      fc.asyncProperty(fc.oneof(fc.string(), fc.constantFrom(...POOL)), async (requested) => {
        expect(await keyAccess.enforceKeyAccess(null, requested)).toBeNull();
        expect(
          await keyAccess.enforceKeyAccessResolved(null, requested, "openai", requested),
        ).toBeNull();
        expect(await keyAccess.enforceKeyAccessProvider(null, requested, null)).toBeNull();
      }),
    );
  });

  it.each([
    { name: "a missing model", requested: undefined },
    { name: "an empty model", requested: "" },
    { name: "a non-string model", requested: 42 },
  ])("denies $name for a restricted key", async ({ requested }) => {
    const ctx = ctxFor(["openai/model-a", "Main"]);

    expect((await keyAccess.enforceKeyAccess(ctx, requested)).status).toBe(403);
    expect((await keyAccess.enforceKeyAccessProvider(ctx, requested, null)).status).toBe(403);
  });

  it("an allowed combo does not grant its members by name, and an allowed member does not grant the combo", async () => {
    expect(await keyAccess.enforceKeyAccess(ctxFor(["Main"]), "Main")).toBeNull();
    expect((await keyAccess.enforceKeyAccess(ctxFor(["Main"]), "openai/model-a")).status).toBe(403);
    expect((await keyAccess.enforceKeyAccess(ctxFor(["openai/model-b"]), "Main")).status).toBe(403);
  });

  it("a name that only looks like a listed combo is denied", async () => {
    expect((await keyAccess.enforceKeyAccess(ctxFor(["Main"]), "MAIN")).status).toBe(403);
  });

  it.each([
    { listed: "cx/gpt-5", requested: "codex/gpt-5" },
    { listed: "codex/gpt-5", requested: "cx/gpt-5" },
  ])("treats $listed and $requested as one target", async ({ listed, requested }) => {
    expect(await keyAccess.enforceKeyAccess(ctxFor([listed]), requested)).toBeNull();
  });

  it("resolved-model gate allows only listed provider/model pairs and denies unverifiable targets", async () => {
    const ctx = ctxFor(["openai/whisper-1"]);

    expect(
      await keyAccess.enforceKeyAccessResolved(ctx, "openai/whisper-1", "openai", "whisper-1"),
    ).toBeNull();
    expect((await keyAccess.enforceKeyAccessResolved(ctx, "groq/x", "groq", "x")).status).toBe(403);
    expect(
      (await keyAccess.enforceKeyAccessResolved(ctx, undefined, undefined, undefined)).status,
    ).toBe(403);
    expect((await keyAccess.enforceKeyAccessResolved(ctx, "openai/", "openai", "")).status).toBe(
      403,
    );
  });

  it("provider-as-model gate allows a listed provider or a listed combo and nothing else", async () => {
    const ctx = ctxFor(["tavily", "Main"]);

    expect(await keyAccess.enforceKeyAccessProvider(ctx, "tavily", null)).toBeNull();
    expect(await keyAccess.enforceKeyAccessProvider(ctx, "Main", ["openai/model-a"])).toBeNull();
    expect((await keyAccess.enforceKeyAccessProvider(ctx, "exa", null)).status).toBe(403);
    expect(
      (await keyAccess.enforceKeyAccessProvider(ctxFor(["tavily"]), "Main", ["openai/model-a"]))
        .status,
    ).toBe(403);
  });

  it("the empty list denies everything in the pool", async () => {
    for (const requested of POOL) {
      expect((await keyAccess.enforceKeyAccess(ctxFor([]), requested)).status).toBe(403);
    }
  });

  it("filters a models list down to the entries the key may call", async () => {
    const [searchKind] = KEY_ACCESS_PROVIDER_AS_MODEL_KINDS;
    const list = [
      { id: "Main", owned_by: KEY_ACCESS_COMBO_OWNER },
      { id: "Other", owned_by: KEY_ACCESS_COMBO_OWNER },
      { id: "openai/model-a", owned_by: "openai" },
      { id: "openai/model-b", owned_by: "openai" },
      { id: "tavily/search", owned_by: "tavily", kind: searchKind },
      { id: "exa/search", owned_by: "exa", kind: searchKind },
      { owned_by: "openai" },
    ];

    const visible = async (allow) =>
      (await keyAccess.filterModelsListForKey(ctxFor(allow), list)).map((e) => e.id);

    expect(await visible(["Main", "openai/model-b", "tavily"])).toEqual([
      "Main",
      "openai/model-b",
      "tavily/search",
    ]);
    expect(await visible([])).toEqual([]);
    expect(await keyAccess.filterModelsListForKey(null, list)).toBe(list);
  });

  it.each([
    {
      name: "a Bearer token",
      headers: { Authorization: "Bearer sk-b" },
      url: "http://localhost/x",
    },
    { name: "x-api-key", headers: { "x-api-key": "sk-b" }, url: "http://localhost/x" },
    { name: "x-goog-api-key", headers: { "x-goog-api-key": "sk-b" }, url: "http://localhost/x" },
    { name: "the key query parameter", headers: {}, url: "http://localhost/x?key=sk-b" },
  ])("identifies a restricted key sent as $name", async ({ headers, url }) => {
    const ctx = await keyAccess.getKeyAccessContext(new Request(url, { headers }));

    expect(ctx).toMatchObject({ keyId: "b", keyName: "b", allow: ["openai/model-b"] });
  });

  it.each([
    { name: "no key", key: null },
    { name: "an unknown key", key: "sk-unknown" },
    { name: "an unrestricted key", key: "sk-open" },
  ])("treats $name as unrestricted", async ({ key }) => {
    expect(
      await keyAccess.getKeyAccessContext(
        new Request("http://localhost/x", { headers: auth(key) }),
      ),
    ).toBeNull();
  });
});

const chat = (model, k) =>
  handleChat(
    post(
      "/v1/chat/completions",
      { model, stream: true, messages: [{ role: "user", content: "hi" }] },
      k,
    ),
  );

describe("chat (/v1/chat/completions, /v1/messages, /v1/responses all use handleChat)", () => {
  beforeEach(() =>
    mocks.getProviderCredentials.mockResolvedValue({
      connectionId: "conn",
      connectionName: "mock",
    }),
  );

  it("unrestricted key reaches the provider for the combo and models", async () => {
    for (const m of ["Main", "openai/model-b"]) {
      expect((await chat(m, "sk-open")).status).toBe(200);
    }
    expect((await chat("openai/model-a", "sk-open")).status).toBe(500);
  });

  it("restricted-to-combo key: combo 200, direct member and unlisted model 403 before any credential lookup", async () => {
    expect((await chat("Main", "sk-combo")).status).toBe(200);
    vi.clearAllMocks();
    for (const m of ["openai/model-a", "openai/model-b", "openai/gpt-4o"]) {
      const r = await chat(m, "sk-combo");
      expect(r.status).toBe(403);
    }
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });

  it("restricted key on an allowed combo still fails over from an erroring member to the next", async () => {
    const r = await chat("Main", "sk-combo");
    expect(r.status).toBe(200);
    const text = await r.text();
    expect(text).toContain("from-model-b");
    const tried = mocks.handleChatCore.mock.calls.map(([a]) => a.modelInfo.model);
    expect(tried).toEqual(["model-a", "model-b"]);
  });

  it("a key restricted to one member cannot reach the combo that would fail over to it", async () => {
    expect((await chat("openai/model-b", "sk-b")).status).toBe(200);
    vi.clearAllMocks();
    expect((await chat("Main", "sk-b")).status).toBe(403);
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });

  it("bypass check: a restricted key sent as x-goog-api-key on the Gemini-compatible route is still restricted", async () => {
    const res = await geminiRoute.POST(
      new Request("http://localhost/v1beta/models/openai/model-a:generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": "sk-b" },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "hi" }] }] }),
      }),
      { params: Promise.resolve({ path: ["openai", "model-a:generateContent"] }) },
    );
    expect(res.status).toBe(403);
    expect(mocks.handleChatCore).not.toHaveBeenCalled();
  });
});

const handlers = [
  [
    "embeddings",
    (m, k) => handleEmbeddings(post("/v1/embeddings", { model: m, input: "x" }, k)),
    "openai/text-embedding-3-small",
    "openai/text-embedding-3-large",
  ],
  [
    "image",
    (m, k) => handleImageGeneration(post("/v1/images/generations", { model: m, prompt: "x" }, k)),
    "openai/dall-e-3",
    "openai/gpt-image-1",
  ],
  [
    "tts",
    (m, k) => handleTts(post("/v1/audio/speech", { model: m, input: "x" }, k)),
    "openai/tts-1",
    "openai/tts-1-hd",
  ],
  [
    "stt",
    (m, k) => {
      const fd = new FormData();
      fd.set("model", m);
      fd.set("file", new Blob([new Uint8Array(4)], { type: "audio/wav" }), "a.wav");
      return handleStt(
        new Request("http://localhost/v1/audio/transcriptions", {
          method: "POST",
          headers: auth(k),
          body: fd,
        }),
      );
    },
    "openai/whisper-1",
    "groq/whisper-large-v3",
  ],
  [
    "video",
    (m, k) =>
      handleVideoCreate(
        post("/v1/videos/generations", { model: m, prompt: "x" }, k),
        "generations",
      ),
    "xai/grok-imagine-video",
    "xai/grok-imagine-video-pro",
  ],
  [
    "search",
    (m, k) => handleSearch(post("/v1/search", { model: m, query: "x" }, k)),
    "tavily",
    "exa",
  ],
  [
    "fetch",
    (m, k) => handleFetch(post("/v1/web/fetch", { model: m, url: "https://example.com" }, k)),
    "tavily",
    "firecrawl",
  ],
  [
    "systemone",
    (m, k) =>
      handleSystemone(post("/v1/systemone", { model: m, state: {}, questions: { q: "?" } }, k)),
    "openai/gpt-4o",
    "openai/gpt-4.1",
  ],
  [
    "gemini-native-tts",
    (m, k) =>
      geminiRoute.POST(
        new Request(`http://localhost/v1beta/models/${m}:generateContent`, {
          method: "POST",
          headers: { "Content-Type": "application/json", ...auth(k) },
          body: JSON.stringify({
            contents: [{ parts: [{ text: "x" }] }],
            generationConfig: { responseModalities: ["AUDIO"] },
          }),
        }),
        { params: Promise.resolve({ path: [`${m}:generateContent`] }) },
      ),
    "gemini-2.5-flash-preview-tts",
    "gemini-2.5-pro-preview-tts",
  ],
];

describe.each(handlers)("%s handler is wired", (_name, call, allowed, denied) => {
  it("denies an unlisted model with 403 before any credential lookup", async () => {
    const r = await call(denied, "sk-media");
    expect(r.status).toBe(403);
    expect((await r.json()).error.message).toContain(denied);
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
  });

  it("lets a listed model through to the credential lookup", async () => {
    const r = await call(allowed, "sk-media");
    expect(r.status).not.toBe(403);
    expect(mocks.getProviderCredentials).toHaveBeenCalled();
  });

  it("lets an unrestricted key through to the credential lookup for the same unlisted model", async () => {
    const r = await call(denied, "sk-open");
    expect(r.status).not.toBe(403);
    expect(mocks.getProviderCredentials).toHaveBeenCalled();
  });

  it("denies everything for the empty-list key", async () => {
    expect((await call(allowed, "sk-empty")).status).toBe(403);
    expect(mocks.getProviderCredentials).not.toHaveBeenCalled();
  });
});

describe("System One fields that can name other models", () => {
  const model = "openrouter/typesafe/jev-1.13";
  const request = {
    state: { step: 1 },
    questions: { q: "?" },
    provider: { order: ["typesafe"] },
    models: ["openai/gpt-4o"],
    route: "fallback",
    plugins: [{ id: "auto-router" }],
  };
  const bodySentUpstream = async (key) => {
    const upstream = vi.fn(async () => Response.json({ answers: {} }));
    vi.stubGlobal("fetch", upstream);
    const response = await handleSystemone(post("/v1/systemone", { model, ...request }, key));
    expect(response.status).toBe(200);
    return JSON.parse(upstream.mock.calls[0][1].body);
  };

  beforeEach(() => {
    mocks.getProviderCredentials.mockResolvedValue({ connectionId: "or", apiKey: "upstream-key" });
    fx.keys["sk-jev"] = {
      id: "j",
      name: "jev",
      isActive: true,
      access: { restricted: true, allow: [model] },
    };
  });
  afterEach(() => vi.unstubAllGlobals());

  it("are dropped from a restricted key's request", async () => {
    const { models: _models, route: _route, plugins: _plugins, ...allowed } = request;
    expect(await bodySentUpstream("sk-jev")).toEqual({ model: "typesafe/jev-1.13", ...allowed });
  });

  it("reach the provider unchanged for an unrestricted key", async () => {
    expect(await bodySentUpstream("sk-open")).toEqual({ model: "typesafe/jev-1.13", ...request });
  });
});

describe("video: a body without a readable model is denied for restricted keys", () => {
  it("no model -> 403 for restricted, untouched for unrestricted", async () => {
    const noModel = (k) =>
      handleVideoCreate(post("/v1/videos/generations", { prompt: "x" }, k), "generations");
    expect((await noModel("sk-media")).status).toBe(403);
    expect((await noModel("sk-open")).status).not.toBe(403);
  });
});

describe("/v1/models routes filter by key", () => {
  const list = async (k) =>
    (
      await (
        await modelsRoute.GET(new Request("http://localhost/v1/models", { headers: auth(k) }))
      ).json()
    ).data.map((m) => m.id);

  it("unrestricted sees the full catalog; restricted keys see only their entries", async () => {
    const all = await list("sk-open");
    expect(all).toContain("Main");
    const someModel = all.find((id) => id.startsWith("openai/"));
    expect(someModel).toBeTruthy();
    fx.keys["sk-mix"] = {
      id: "x",
      name: "mix",
      isActive: true,
      access: { restricted: true, allow: ["Main", someModel.toUpperCase()] },
    };
    expect(await list("sk-mix")).toEqual(["Main", someModel]);
    expect(await list("sk-combo")).toEqual(["Main"]);
    expect(await list("sk-empty")).toEqual([]);
    expect(await list(null)).toEqual(all);
  });

  it("/v1/models/{kind} and single-model lookup are filtered too", async () => {
    const kind = async (k, path) =>
      modelsKindRoute.GET(
        new Request(`http://localhost/v1/models/${path.join("/")}`, { headers: auth(k) }),
        {
          params: Promise.resolve({ model: path }),
        },
      );
    const emb = await (await kind("sk-open", ["embedding"])).json();
    expect(emb.data.length).toBeGreaterThan(0);
    expect((await (await kind("sk-empty", ["embedding"])).json()).data).toEqual([]);
    const all = (await (await modelsRoute.GET(new Request("http://localhost/v1/models"))).json())
      .data;
    const one = all.find((m) => m.owned_by !== "combo").id;
    expect((await kind("sk-open", one.split("/"))).status).toBe(200);
    expect((await kind("sk-empty", one.split("/"))).status).toBe(404);
  });
});
