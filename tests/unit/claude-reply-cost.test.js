import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: fetchMock,
  proxyAwareFetch: fetchMock,
}));
vi.mock("@/lib/notify/index.js", () => ({ notify: async () => ({ ok: true }) }));

const MODEL = "claude-opus-5-5";
const COMPATIBLE = "anthropic-compatible-test";
const PRICE_PER_SEARCH = 0.01;
const WAIT_FOR_ROW = { interval: 1, timeout: 5000 };
const TOKENS = { input_tokens: 1000, output_tokens: 200, cache_read_input_tokens: 4000 };
const searched = (count) => ({ server_tool_use: { web_search_requests: count } });

const originalDataDir = process.env.DATA_DIR;
let dataDir;
let db;
let adapter;
let billing;
let budgets;
let calculateCost;
let handleChatCore;
let requestTrace;
let traceRoute;

function forgetDatabase() {
  delete global._dbAdapter;
  delete global._regentBudgetState;
  delete global._regentBillingState;
}

beforeAll(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-claude-reply-cost-"));
  process.env.DATA_DIR = dataDir;
  forgetDatabase();
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  billing = await import("@/lib/billing/index.js");
  budgets = await import("@/lib/budgets/index.js");
  ({ calculateCost } = await import("@/lib/db/repos/usageRepo.js"));
  ({ handleChatCore } = await import("../../open-sse/handlers/chatCore.js"));
  requestTrace = await import("@/lib/requestTrace.js");
  traceRoute = await import("../../src/app/api/usage/traces/[id]/route.js");
});

afterAll(async () => {
  await requestTrace.flushTraces();
  await vi.dynamicImportSettled();
  global._dbAdapter?.instance?.close?.();
  forgetDatabase();
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

beforeEach(() => {
  adapter.run("DELETE FROM usageHistory");
  fetchMock.mockReset();
});

function eventStream(startUsage, deltaUsages) {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model: MODEL,
        content: [],
        usage: { ...TOKENS, output_tokens: 1, ...startUsage },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    { type: "content_block_stop", index: 0 },
    ...deltaUsages.map((usage, i) => ({
      type: "message_delta",
      delta: i === deltaUsages.length - 1 ? { stop_reason: "end_turn" } : {},
      usage: { output_tokens: TOKENS.output_tokens, ...usage },
    })),
    { type: "message_stop" },
  ];
  const text = events.map((e) => `event: ${e.type}\ndata: ${JSON.stringify(e)}\n\n`).join("");
  return new Response(text, { headers: { "content-type": "text/event-stream" } });
}

const wholeReply = (usage) =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: MODEL,
    content: [{ type: "text", text: "ok" }],
    stop_reason: "end_turn",
    usage: { ...TOKENS, ...usage },
  });

const CLIENTS = {
  "Claude Code": {
    endpoint: "/v1/messages",
    sourceFormat: "claude",
    userAgent: "claude-cli/2.1.0 (external, cli)",
  },
  Claude: { endpoint: "/v1/messages", sourceFormat: "claude" },
  OpenAI: { endpoint: "/v1/chat/completions", sourceFormat: "openai" },
  Responses: { endpoint: "/v1/responses", sourceFormat: "openai-responses" },
};
const messagesOf = (sourceFormat) =>
  sourceFormat === "openai-responses"
    ? { input: "hi" }
    : { max_tokens: 50, messages: [{ role: "user", content: "hi" }] };

const API_KEY_CREDENTIALS = {
  apiKey: "sk-ant-fake",
  providerSpecificData: { baseUrl: "https://api.anthropic.com/v1" },
};
const CREDENTIALS = {
  claude: { accessToken: "sk-ant-oat-fake" },
  zed: {
    accessToken: "zed-fake",
    providerSpecificData: { userId: "user-test", organizationId: "org-test" },
  },
};

const zedAnswering = (reply) => async (url) => {
  const { pathname } = new URL(url);
  if (pathname === "/client/llm_tokens") return Response.json({ token: "zed-llm-fake" });
  if (pathname === "/models")
    return Response.json({ models: [{ id: MODEL, provider: "anthropic" }] });
  const lines = (await reply().text()).split("\n").filter((line) => line.startsWith("data: "));
  return new Response(lines.map((line) => `{"event":${line.slice("data: ".length)}}\n`).join(""));
};

async function send({ client, provider = "anthropic", stream, reply, apiKey }) {
  const { endpoint, sourceFormat, userAgent } = CLIENTS[client];
  const body = { model: MODEL, stream, ...messagesOf(sourceFormat) };
  const headers = userAgent ? { "user-agent": userAgent } : {};
  const trace = requestTrace.startTrace({ endpoint, requestedModel: MODEL });
  fetchMock.mockImplementation(provider === "zed" ? zedAnswering(reply) : async () => reply());
  adapter.run("DELETE FROM usageHistory");

  const result = await handleChatCore({
    traceAttempt: requestTrace.beginAttempt({ provider, model: MODEL }, trace),
    body,
    modelInfo: { provider, model: MODEL },
    credentials: CREDENTIALS[provider] ?? API_KEY_CREDENTIALS,
    clientRawRequest: { endpoint, body, headers },
    connectionId: "conn-test",
    apiKey,
    userAgent,
    sourceFormatOverride: sourceFormat,
  });
  expect(result.success).toBe(true);
  const text = await result.response.text();
  const row = await vi.waitFor(() => {
    const [saved] = adapter.all("SELECT cost, tokens FROM usageHistory");
    expect(saved).toBeDefined();
    return saved;
  }, WAIT_FOR_ROW);
  const params = Promise.resolve({ id: trace.id });
  const traced = await (await traceRoute.GET(new Request("http://localhost"), { params })).json();
  return { text, cost: row.cost, tokens: JSON.parse(row.tokens), traceCost: traced.cost };
}

const streamedTwoSearches = () => eventStream(searched(1), [searched(2), searched(2)]);
const streamedNoSearch = () => eventStream({}, [{}, {}]);
const wholeTwoSearches = () => wholeReply(searched(2));
const wholeNoSearch = () => wholeReply({});

describe("a reply that reports web searches", () => {
  const cases = Object.keys(CLIENTS).flatMap((client) =>
    ["claude", "anthropic", COMPATIBLE].flatMap((provider) => [
      [client, provider, "stream", true, streamedTwoSearches, streamedNoSearch],
      [client, provider, "whole reply", false, wholeTwoSearches, wholeNoSearch],
    ]),
  );

  it.each(cases)(
    "%s client on %s, %s: costs its tokens plus the highest count once",
    async (client, provider, _kind, stream, withSearches, withoutSearch) => {
      const plain = await send({ client, provider, stream, reply: withoutSearch });
      const search = await send({ client, provider, stream, reply: withSearches });

      expect(plain.cost).toBeGreaterThan(0);
      expect(plain.tokens).not.toHaveProperty("web_search_requests");
      expect(search.cost - plain.cost).toBeCloseTo(2 * PRICE_PER_SEARCH, 10);
      expect(search.tokens).toEqual({ ...plain.tokens, web_search_requests: 2 });
      expect(plain.traceCost).toBeCloseTo(plain.cost, 10);
      expect(search.traceCost).toBeCloseTo(search.cost, 10);

      const speaksClaude = CLIENTS[client].sourceFormat === "claude";
      expect(search.text.includes('"server_tool_use":{"web_search_requests":2}')).toBe(
        speaksClaude,
      );
      if (!speaksClaude) expect(search.text).not.toContain("web_search");
    },
  );

  it.each(
    Object.keys(CLIENTS).flatMap((client) => [
      [client, "stream", true],
      [client, "whole reply", false],
    ]),
  )(
    "%s client on zed, %s: has its searches recorded, not charged or sent",
    async (client, _kind, stream) => {
      const provider = "zed";
      const plain = await send({ client, provider, stream, reply: streamedNoSearch });
      const search = await send({ client, provider, stream, reply: streamedTwoSearches });
      expect(search.tokens).toEqual({ ...plain.tokens, web_search_requests: 2 });
      expect(search.cost).toBe(plain.cost);
      expect(search.text).not.toContain("web_search");
    },
  );

  it.each(["Claude", "OpenAI"])(
    "a %s client that wants a whole reply is charged when the provider streams anyway",
    async (client) => {
      const plain = await send({ client, stream: false, reply: streamedNoSearch });
      const search = await send({ client, stream: false, reply: streamedTwoSearches });
      expect(search.cost - plain.cost).toBeCloseTo(2 * PRICE_PER_SEARCH, 10);
      expect(search.traceCost).toBeCloseTo(search.cost, 10);
      if (client === "OpenAI") expect(search.text).not.toContain("web_search_requests");
    },
  );

  it.each([-1, 1.5, "2", null, {}])("a count of %j adds nothing", async (count) => {
    for (const client of ["Claude Code", "OpenAI"]) {
      const plain = await send({ client, stream: true, reply: streamedNoSearch });
      const malformed = await send({
        client,
        stream: true,
        reply: () => eventStream({}, [searched(count)]),
      });
      expect(malformed.cost).toBe(plain.cost);
      expect(malformed.tokens).toEqual(plain.tokens);
    }
    const plain = await send({ client: "Claude", stream: false, reply: wholeNoSearch });
    const malformed = await send({
      client: "Claude",
      stream: false,
      reply: () => wholeReply(searched(count)),
    });
    expect(malformed.cost).toBe(plain.cost);
    expect(malformed.tokens).toEqual(plain.tokens);
  });
});

describe("the trace of a request with 1-hour cache writes", () => {
  it("shows the cost of the usage record", async () => {
    const usage = {
      cache_creation_input_tokens: 900,
      cache_creation: { ephemeral_5m_input_tokens: 0, ephemeral_1h_input_tokens: 900 },
      ...searched(1),
    };
    const { cost, traceCost } = await send({
      client: "Claude Code",
      stream: true,
      reply: () => eventStream(usage, [usage]),
    });
    expect(traceCost).toBeCloseTo(cost, 10);
  });
});

describe("a Claude stream with 5-minute and 1-hour cache writes", () => {
  const COST_OF_WRITES = (30_000 * 5 + 70_000 * 8) / 1_000_000;
  const COST_AT_5_MINUTE_PRICE = (100_000 * 5) / 1_000_000;
  const total = { cache_creation_input_tokens: 100_000 };
  const withBreakdown = (cache_creation) => ({ ...total, cache_creation });
  const split = withBreakdown({
    ephemeral_5m_input_tokens: 30_000,
    ephemeral_1h_input_tokens: 70_000,
  });
  const splitReported = {
    "at the start only": () => eventStream(split, [total, total]),
    "in every event": () => eventStream(split, [split, split]),
    "at the end only": () => eventStream(total, [split]),
  };
  const noWrites = () => eventStream({}, [{}]);
  const noBreakdown = () => eventStream(total, [total]);
  const streamedOrWhole = Object.keys(CLIENTS).flatMap((client) => [
    [client, "stream", true],
    [client, "whole reply", false],
  ]);

  const usagesSentIn = (text) =>
    text
      .split("\n")
      .map((line) => line.replace(/^data: /, ""))
      .filter((line) => line.startsWith("{"))
      .map((line) => JSON.parse(line))
      .map((sent) => sent.usage ?? sent.response?.usage)
      .filter(Boolean);

  const fromAnthropicOrZed = ["anthropic", "zed"].flatMap((provider) =>
    streamedOrWhole.map(([client, kind, stream]) => [client, provider, kind, stream]),
  );
  const getsNoBreakdown = ([client, provider]) =>
    provider === "zed" || CLIENTS[client].sourceFormat !== "claude";

  it.each(fromAnthropicOrZed)(
    "%s client on %s, %s: charges each at its own price, once",
    async (client, provider, _kind, stream) => {
      const plain = await send({ client, provider, stream, reply: noWrites });
      for (const reply of Object.values(splitReported)) {
        const { cost, tokens, traceCost } = await send({ client, provider, stream, reply });
        expect(cost - plain.cost).toBeCloseTo(COST_OF_WRITES, 10);
        expect(traceCost).toBeCloseTo(cost, 10);
        expect(tokens.cache_creation_1h_input_tokens).toBe(70_000);
      }
    },
  );

  it.each(fromAnthropicOrZed.filter(getsNoBreakdown))(
    "%s client on %s, %s: gets the same usage as without the breakdown",
    async (client, provider, _kind, stream) => {
      const without = await send({ client, provider, stream, reply: noBreakdown });
      const usages = usagesSentIn(without.text);
      expect(usages.length).toBeGreaterThan(0);
      for (const reply of Object.values(splitReported)) {
        const { text } = await send({ client, provider, stream, reply });
        expect(usagesSentIn(text)).toEqual(usages);
      }
    },
  );

  it.each([
    null,
    "x",
    {},
    { ephemeral_1h_input_tokens: null },
    { ephemeral_1h_input_tokens: "x" },
    { ephemeral_1h_input_tokens: -5 },
  ])("charges the 5-minute price for a breakdown of %j", async (breakdown) => {
    const malformed = withBreakdown(breakdown);
    for (const [client, , stream] of streamedOrWhole) {
      const plain = await send({ client, stream, reply: noWrites });
      const { cost } = await send({
        client,
        stream,
        reply: () => eventStream(malformed, [malformed]),
      });
      expect(cost - plain.cost).toBeCloseTo(COST_AT_5_MINUTE_PRICE, 10);
    }
  });

  it("raises the global budget and a markup plan's key alike for every client", async () => {
    const { id, key } = await db.createApiKey("cache-writes", "machine-fixture");
    const plansRepo = await import("@/lib/db/repos/pricePlansRepo.js");
    const plan = { name: "cache-writes", markupPercent: 50, rates: [] };
    await plansRepo.setPricePlan("cache-writes", plan);
    await plansRepo.setKeyPlanId(id, "cache-writes");
    billing.invalidateBillingCache();
    const limits = { period: "month", spendLimit: 1000 };
    const { value: budget } = budgets.validateBudget(limits, { isKey: false });

    const spendAfter = async (client, reply) => {
      await send({ client, stream: true, reply, apiKey: key });
      const [{ charge }] = adapter.all("SELECT charge FROM usageHistory");
      budgets.invalidateBudgetCache({ counters: true });
      const { spend } = await budgets.budgetStatus("global", budget);
      return { charge, spend };
    };
    for (const client of Object.keys(CLIENTS)) {
      const plain = await spendAfter(client, noWrites);
      const written = await spendAfter(client, splitReported["at the start only"]);
      expect(written.spend - plain.spend).toBeCloseTo(COST_OF_WRITES, 10);
      expect(written.charge - plain.charge).toBeCloseTo(COST_OF_WRITES * 1.5, 10);
    }
  });
});

describe("the price of a search", () => {
  const tokens = { prompt_tokens: 1_000_000, completion_tokens: 0 };
  const withSearch = { ...tokens, web_search_requests: 1 };

  it("comes on top of the owner's own token price, and stands alone for a model without one", async () => {
    await db.updatePricing({ anthropic: { [MODEL]: { input: 7, output: 7 } } });
    expect(await calculateCost("anthropic", MODEL, withSearch)).toBeCloseTo(7.01, 10);
    await db.resetPricing("anthropic", MODEL);
    expect(await calculateCost(COMPATIBLE, "my-claude", tokens)).toBe(0);
    expect(await calculateCost(COMPATIBLE, "my-claude", withSearch)).toBe(PRICE_PER_SEARCH);
  });

  it.each([
    ["openrouter", "anthropic/claude-opus-5.5"],
    ["deepseek", "deepseek-chat"],
    ["github", "claude-opus-4.5"],
    [COMPATIBLE, "glm-5"],
  ])("isn't charged on %s for %s", async (provider, model) => {
    expect(await calculateCost(provider, model, withSearch)).toBe(
      await calculateCost(provider, model, tokens),
    );
  });

  it("leaves a cost the provider reported as it is", async () => {
    const billed = { ...withSearch, cost_usd: 0.5 };
    expect(await calculateCost("openrouter", MODEL, billed)).toBe(0.5);
    expect(await calculateCost("kiro", MODEL, { ...withSearch, credits: 10 })).toBeCloseTo(0.2, 10);
  });

  it("raises the global budget and a markup plan's key, but not a key with a custom rate", async () => {
    const markupKey = await db.createApiKey("markup", "machine-fixture");
    const rateKey = await db.createApiKey("rate", "machine-fixture");
    const plansRepo = await import("@/lib/db/repos/pricePlansRepo.js");
    const rates = [{ model: MODEL, input: 3, output: 3, cached: null }];
    await plansRepo.setPricePlan("markup", { name: "markup", markupPercent: 50, rates: [] });
    await plansRepo.setPricePlan("rate", { name: "rate", markupPercent: 0, rates });
    await plansRepo.setKeyPlanId(markupKey.id, "markup");
    await plansRepo.setKeyPlanId(rateKey.id, "rate");
    billing.invalidateBillingCache();
    const limits = { period: "month", spendLimit: 1000 };
    const { value: budget } = budgets.validateBudget(limits, { isKey: false });

    const spendAfter = async (usage) => {
      adapter.run("DELETE FROM usageHistory");
      for (const { key } of [markupKey, rateKey])
        await db.saveRequestUsage({
          provider: "anthropic",
          model: MODEL,
          tokens: usage,
          apiKey: key,
        });
      const [markup, rate] = adapter.all("SELECT charge FROM usageHistory ORDER BY id");
      budgets.invalidateBudgetCache({ counters: true });
      const { spend } = await budgets.budgetStatus("global", budget);
      return { markup: markup.charge, rate: rate.charge, global: spend };
    };
    const plain = await spendAfter(tokens);
    const search = await spendAfter(withSearch);
    expect(search.markup - plain.markup).toBeCloseTo(PRICE_PER_SEARCH * 1.5, 10);
    expect(search.global - plain.global).toBeCloseTo(PRICE_PER_SEARCH * 2, 10);
    expect(search.rate).toBe(plain.rate);
  });
});
