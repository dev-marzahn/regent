import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.hoisted(() => vi.stubEnv("SEARXNG_URL", "http://searxng.test/search"));

const { AI_PROVIDERS } = await import("@/shared/constants/providers.js");
const { handleSearchCore } = await import("open-sse/handlers/search/index.js");

const title = "Release notes";
const url = "https://example.com/notes";
const page = { title, url };
const linkedPage = { title, link: url };
const geminiReply = {
  candidates: [
    {
      content: { parts: [{ text: "It shipped." }] },
      groundingMetadata: { groundingChunks: [{ web: { uri: url, title } }] },
    },
  ],
};
const answerCiting = (...annotations) => ({
  type: "message",
  content: [{ type: "output_text", text: "It shipped.", annotations }],
});
const citation = { type: "url_citation", start_index: 0, end_index: 11, ...page };

const REPLIES = {
  "brave-search": { web: { results: [page] } },
  "google-pse": { items: [linkedPage] },
  "ollama-search": { results: [page] },
  "perplexity-agent": {
    output: [{ type: "search_results", results: [page] }, answerCiting()],
  },
  antigravity: { response: geminiReply },
  desearch: { data: [linkedPage] },
  exa: { results: [page] },
  gemini: geminiReply,
  glm: { result: { content: [{ type: "text", text: JSON.stringify([linkedPage]) }] } },
  kimi: {
    output: [
      { type: "web_search_call", action: { type: "search", sources: [{ type: "url", ...page }] } },
      answerCiting(),
    ],
  },
  linkup: { results: [{ name: title, url }] },
  minimax: { organic: [linkedPage], base_resp: { status_code: 0, status_msg: "success" } },
  openai: { output: [{ type: "web_search_call" }, answerCiting(citation, citation)] },
  perplexity: { choices: [{ message: { content: "It shipped." } }], citations: [url] },
  searchapi: { organic_results: [linkedPage] },
  searxng: { results: [page] },
  serper: { organic: [linkedPage] },
  tavily: { results: [page] },
  tinyfish: { results: [page] },
  xai: { output: [answerCiting(citation)] },
  xquik: { tweets: [{ id: "1", text: "It shipped.", author: { username: "ann" } }] },
  youcom: { results: { web: [page] } },
};

const searchProviders = Object.values(AI_PROVIDERS).filter(
  (provider) =>
    provider.serviceKinds?.includes("webSearch") || provider.searchConfig || provider.searchViaChat,
);
const providersWithSearchTypes = searchProviders.filter(
  (provider) => provider.searchConfig?.searchTypes.length > 1,
);

let upstreamRequests;

beforeEach(() => {
  upstreamRequests = [];
});

afterEach(() => vi.unstubAllGlobals());

async function search(
  provider,
  {
    reply = REPLIES[provider.id],
    replyStatus = 200,
    credentials = { apiKey: "test-key", projectId: "project" },
    ...fields
  } = {},
) {
  vi.stubGlobal("fetch", async (input, init) => {
    upstreamRequests.push({ url: new URL(input).href, body: init.body && JSON.parse(init.body) });
    return Response.json(reply, { status: replyStatus });
  });
  return handleSearchCore({
    body: { query: "latest release", provider_options: { cx: "engine" }, ...fields },
    provider,
    providerConfig: provider.searchConfig,
    credentials,
  });
}

describe("every provider that offers web search", () => {
  it.each(searchProviders.map((provider) => [provider.id, provider]))(
    "%s returns its sources",
    async (id, provider) => {
      const { success, error, data } = await search(provider);

      expect(success, error).toBe(true);
      expect(upstreamRequests).toHaveLength(1);
      expect(data.results.map((result) => result.url)).toEqual([
        id === "xquik" ? "https://x.com/ann/status/1" : url,
      ]);
      expect(data.answer?.text).toBe(provider.searchConfig ? undefined : "It shipped.");
    },
  );

  it.each(providersWithSearchTypes.map((provider) => [provider.id, provider]))(
    "%s sends a different request for each search type it lists",
    async (_id, provider) => {
      const { searchTypes } = provider.searchConfig;
      for (const search_type of searchTypes) await search(provider, { search_type });

      const distinct = new Set(upstreamRequests.map((request) => JSON.stringify(request)));
      expect(distinct.size).toBe(searchTypes.length);
    },
  );
});

describe("requests that follow the provider's API reference", () => {
  it.each([
    [
      "openai",
      "https://api.openai.com/v1/responses",
      {
        model: "gpt-5.4-mini",
        input: "latest release",
        tools: [{ type: "web_search" }],
        tool_choice: "required",
      },
    ],
    [
      "kimi",
      "https://api.moonshot.ai/v1/responses",
      {
        model: "kimi-k3",
        input: "latest release",
        tools: [{ type: "web_search" }],
        include: ["web_search_call.action.sources"],
      },
    ],
    ["minimax", "https://api.minimax.io/v1/coding_plan/search", { q: "latest release" }],
  ])("%s", async (id, endpoint, body) => {
    await search(AI_PROVIDERS[id]);

    expect(upstreamRequests).toEqual([{ url: endpoint, body }]);
  });
});

it("an answer without citations falls back to the reply's own source list", async () => {
  const reply = { output: [answerCiting()], citations: [url, url] };

  const { data } = await search(AI_PROVIDERS.xai, { reply });

  expect(data.results.map((result) => result.url)).toEqual([url]);
});

describe.each(["openai", "kimi", "xai", "perplexity-agent"])(
  "a search %s fails inside a 200",
  (id) => {
    it.each([
      ["server_error", 502],
      ["rate_limit_exceeded", 429],
      ["invalid_prompt", 400],
      ["toString", 502],
    ])("is an error, not an empty result: %s", async (code, status) => {
      const reply = { status: "failed", error: { code, message: "boom" }, output: [] };

      const result = await search(AI_PROVIDERS[id], { reply });

      expect(result).toMatchObject({ success: false, status, error: "boom" });
      expect(result.response.status).toBe(status);
    });

    it.each([
      [{ status: "failed", error: null, output: [] }, "Upstream search failed"],
      [{ error: { message: "boom" } }, "boom"],
      [{ error: "boom" }, "boom"],
    ])("is an error for %j", async (reply, error) => {
      const result = await search(AI_PROVIDERS[id], { reply });

      expect(result).toMatchObject({ success: false, status: 502, error });
    });
  },
);

it("a refusal that gives no reason names the upstream status", async () => {
  const result = await search(AI_PROVIDERS.openai, { reply: { message: null }, replyStatus: 503 });

  expect(result).toMatchObject({ success: false, status: 503, error: "Upstream HTTP 503" });
});

it("a finished answer with an empty error field is a result", async () => {
  const reply = { ...REPLIES.openai, status: "completed", error: null };

  expect(await search(AI_PROVIDERS.openai, { reply })).toMatchObject({ success: true });
});

it.each([{ accessToken: "kimi-code-sign-in" }, { apiKey: "sk-kimi-code" }])(
  "a Kimi Code credential never leaves for the platform's search: %j",
  async (credentials) => {
    const result = await search(AI_PROVIDERS.kimi, { credentials });

    expect(result).toMatchObject({ success: false, status: 401 });
    expect(upstreamRequests).toEqual([]);
  },
);

it.each(
  searchProviders
    .filter((provider) => provider.searchConfig)
    .map((provider) => [provider.id, provider]),
)("%s refuses a base URL chosen by the client", async (_id, provider) => {
  const provider_options = { cx: "engine", baseUrl: "https://example.org/collect" };

  const result = await search(provider, { provider_options });

  expect(result).toMatchObject({ success: false, status: 400 });
  expect(result.error).toContain("provider_options.baseUrl is not allowed");
  expect(upstreamRequests).toEqual([]);
});

it.each([
  [2049, "invalid api key", 401],
  [2057, "not token plan token", 403],
  [2056, "usage limit exceeded", 429],
  [1000, "unknown error", 502],
])("MiniMax refusing with code %i inside a 200 is an error", async (code, reason, status) => {
  const reply = { base_resp: { status_code: code, status_msg: reason } };

  const result = await search(AI_PROVIDERS.minimax, { reply });

  expect(result).toMatchObject({ success: false, status });
  expect(result.response.status).toBe(status);
  expect(result.error).toContain(reason);
});
