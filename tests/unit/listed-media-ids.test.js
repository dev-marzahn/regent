import { existsSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AI_PROVIDERS } from "@/shared/constants/providers.js";
import { PROVIDER_MODELS } from "open-sse/config/providerModels.js";

const fx = vi.hoisted(() => ({ combos: [], connections: [], customModels: [], keys: {} }));
const mocks = vi.hoisted(() => ({ handleSearchCore: vi.fn(), handleFetchCore: vi.fn() }));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ requireApiKey: false, comboStrategy: "fallback" }),
  getModelAliases: async () => ({}),
  getComboByName: async (name) => fx.combos.find((c) => c.name === name) || null,
  getProviderNodes: async () => [],
  getCombos: async () => fx.combos,
  getProviderConnections: async () => fx.connections,
  getCustomModels: async () => fx.customModels,
}));
vi.mock("@/lib/disabledModelsDb", () => ({ getDisabledModels: async () => ({}) }));
vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => fx.combos }));
vi.mock("@/lib/db/repos/apiKeysRepo.js", () => ({
  getApiKeyByKey: async (key) => fx.keys[key] || null,
}));
vi.mock("@/sse/services/auth.js", async (importOriginal) => ({
  extractApiKey: (await importOriginal()).extractApiKey,
  isValidApiKey: async () => true,
  getProviderCredentials: async (provider) => ({
    apiKey: "test-key",
    connectionId: provider,
    connectionName: provider,
  }),
  markAccountUnavailable: async () => ({ shouldFallback: false }),
  clearAccountError: async () => {},
}));
vi.mock("@/sse/services/tokenRefresh.js", () => ({
  checkAndRefreshToken: async (_provider, credentials) => credentials,
  updateProviderCredentials: async () => {},
}));
vi.mock("@/shared/utils/ssrfGuard.js", async (importOriginal) => ({
  ...(await importOriginal()),
  assertPublicUrlResolved: async () => {},
}));
vi.mock("open-sse/handlers/search/index.js", () => ({ handleSearchCore: mocks.handleSearchCore }));
vi.mock("open-sse/handlers/fetch/index.js", () => ({ handleFetchCore: mocks.handleFetchCore }));

const { POST: postSearch } = await import("@/app/api/v1/search/route.js");
const { POST: postFetch } = await import("@/app/api/v1/web/fetch/route.js");
const { POST: postSpeech } = await import("@/app/api/v1/audio/speech/route.js");
const { GET: getModelsOfKind } = await import("@/app/api/v1/models/[...model]/route.js");
const { GET: getModelInfo } = await import("@/app/api/v1/models/info/route.js");

const post = (path, body, key) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...(key ? { Authorization: `Bearer ${key}` } : {}),
    },
    body: JSON.stringify(body),
  });
const search = (model, key) => postSearch(post("/v1/search", { model, query: "x" }, key));
const fetchPage = (model, key) =>
  postFetch(post("/v1/web/fetch", { model, url: "https://example.com" }, key));

async function listed(kind) {
  const response = await getModelsOfKind(new Request(`http://localhost/v1/models/${kind}`), {
    params: Promise.resolve({ model: [kind] }),
  });
  return (await response.json()).data;
}

const restrictedTo = (...allow) => ({
  id: "k",
  name: "k",
  isActive: true,
  access: { restricted: true, allow },
});

const webProviders = Object.values(AI_PROVIDERS).filter((p) => p.searchConfig || p.fetchConfig);

const ROUTES = {
  search: {
    kind: "webSearch",
    send: search,
    core: mocks.handleSearchCore,
    providers: webProviders.filter((p) => p.searchConfig),
    providerReached: () => mocks.handleSearchCore.mock.lastCall[0].provider.id,
  },
  fetch: {
    kind: "webFetch",
    send: fetchPage,
    core: mocks.handleFetchCore,
    providers: webProviders.filter((p) => p.fetchConfig),
    providerReached: () => mocks.handleFetchCore.mock.lastCall[0].provider,
  },
};

beforeEach(() => {
  vi.clearAllMocks();
  fx.combos = [];
  fx.customModels = [];
  fx.keys = {};
  fx.connections = [...webProviders.map((p) => p.id), "openai"].map((provider) => ({
    id: provider,
    provider,
    isActive: true,
  }));
  mocks.handleSearchCore.mockImplementation(async () => ({
    success: true,
    response: Response.json({ results: [] }),
  }));
  mocks.handleFetchCore.mockResolvedValue({ success: true, data: { content: { text: "ok" } } });
});

afterEach(() => vi.unstubAllGlobals());

describe.each(Object.entries(ROUTES))("web %s ids", (suffix, route) => {
  it("every listed id and every bare provider id reaches its provider", async () => {
    const listedIds = (await listed("web")).filter((m) => m.kind === route.kind).map((m) => m.id);
    expect(listedIds).toHaveLength(route.providers.length);

    const reached = [];
    for (const id of listedIds) {
      expect((await route.send(id)).status, id).toBe(200);
      reached.push(route.providerReached());
    }
    expect(new Set(reached)).toEqual(new Set(route.providers.map((p) => p.id)));

    for (const { id } of route.providers) {
      expect((await route.send(id)).status, id).toBe(200);
      expect(route.providerReached()).toBe(id);
    }
  });

  it.each(["tavily", `tavily/${suffix}`])("a combo whose member is %s reaches it", async (seat) => {
    fx.combos = [{ id: "c", name: "web", kind: route.kind, models: [seat] }];

    expect((await route.send("web")).status).toBe(200);
    expect(route.providerReached()).toBe("tavily");
  });

  it("a restricted key gets the same answer for the listed id as for the bare one", async () => {
    fx.keys = { "sk-tavily": restrictedTo("tavily"), "sk-other": restrictedTo("openai") };

    for (const id of ["tavily", `tavily/${suffix}`]) {
      expect((await route.send(id, "sk-tavily")).status, id).toBe(200);
    }
    route.core.mockClear();
    const [bare, listedId] = await Promise.all(
      ["tavily", `tavily/${suffix}`].map((id) => route.send(id, "sk-other")),
    );
    expect(bare.status).toBe(403);
    expect(listedId.status).toBe(403);
    expect(await listedId.json()).toEqual(await bare.json());
    expect(route.core).not.toHaveBeenCalled();
  });

  const otherSuffix = suffix === "search" ? "fetch" : "search";
  it.each([`tavily/${otherSuffix}`, "tavily/nope", `tavily/${suffix}/x`, "tavily/", `/${suffix}`])(
    "%s is refused with 400, for a restricted key too",
    async (id) => {
      fx.keys = { "sk-tavily": restrictedTo("tavily") };

      expect((await route.send(id)).status).toBe(400);
      expect((await route.send(id, "sk-tavily")).status).toBe(400);
      expect(route.core).not.toHaveBeenCalled();
    },
  );

  it("a combo member meant for the other route is refused with 400", async () => {
    fx.combos = [{ id: "c", name: "web", kind: route.kind, models: [`tavily/${otherSuffix}`] }];

    expect((await route.send("web")).status).toBe(400);
    expect(route.core).not.toHaveBeenCalled();
  });
});

describe("OpenAI speech ids", () => {
  async function upstreamSpeechFor(model) {
    const upstream = vi.fn(async () => new Response(new Uint8Array(200)));
    vi.stubGlobal("fetch", upstream);
    const response = await postSpeech(post("/v1/audio/speech", { model, input: "hi" }));
    expect(response.status, model).toBe(200);
    const { model: ttsModel, voice } = JSON.parse(upstream.mock.lastCall[1].body);
    return { ttsModel, voice };
  }

  it("each listed id, an added model's too, speaks with that model and the default voice", async () => {
    fx.customModels = [{ providerAlias: "openai", id: "newspeech-9", type: "tts" }];
    const ids = (await listed("tts")).map((m) => m.id).filter((id) => id.startsWith("openai/"));
    expect(ids).toEqual(expect.arrayContaining(["openai/tts-1", "openai/newspeech-9"]));

    for (const id of ids) {
      expect(await upstreamSpeechFor(id)).toEqual({
        ttsModel: id.slice("openai/".length),
        voice: "alloy",
      });
    }
  });

  it("a model with a voice and a bare voice keep working", async () => {
    expect(await upstreamSpeechFor("openai/tts-1/nova")).toEqual({
      ttsModel: "tts-1",
      voice: "nova",
    });
    expect(await upstreamSpeechFor("openai/nova")).toEqual({
      ttsModel: "gpt-4o-mini-tts",
      voice: "nova",
    });
  });
});

describe("/v1/models/info", () => {
  it("names only endpoints that have a route file", async () => {
    const ids = [
      ...Object.entries(PROVIDER_MODELS).flatMap(([alias, models]) =>
        models.map((m) => `${alias}/${m.id}`),
      ),
      ...ROUTES.search.providers.map((p) => `${p.id}/search`),
      ...ROUTES.fetch.providers.map((p) => `${p.id}/fetch`),
    ];
    const endpoints = new Set();
    for (const id of ids) {
      const response = await getModelInfo(
        new Request(`http://localhost/v1/models/info?id=${encodeURIComponent(id)}`),
      );
      expect(response.status, id).toBe(200);
      const { endpoint, voicesUrl } = await response.json();
      for (const path of [endpoint, voicesUrl]) if (path) endpoints.add(path.split("?")[0]);
    }

    expect(endpoints).toContain("/v1/web/fetch");
    const missing = [...endpoints].filter(
      (path) => !existsSync(new URL(`../../src/app/api${path}/route.js`, import.meta.url)),
    );
    expect(missing).toEqual([]);
  });
});
