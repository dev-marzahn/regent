import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import {
  settleRequestBackgroundWork,
  usageDbWithoutStorage,
} from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", () => usageDbWithoutStorage());
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const db = await import("@/lib/db/index.js");
const { handleChat } = await import("../../src/sse/handlers/chat.js");
const geminiRoute = await import("../../src/app/api/v1beta/models/[...path]/route.js");
const ollamaRoute = await import("../../src/app/api/v1/api/chat/route.js");
const compactRoute = await import("../../src/app/api/v1/responses/compact/route.js");
const playgroundRoute = await import("../../src/app/api/dashboard/chat/completions/route.js");
const { createDashboardAuthToken } = await import("@/lib/auth/dashboardSession.js");

const SECOND = 1000;
const CLOCK_STEP_MS = 250;
const STARTING = "The model server is starting.";
const ANSWER = "The gates open.";
const OPENAI = "openai-compatible-chat-gates";
const CLAUDE = "anthropic-compatible-gates";
const BACKUP = "openai-compatible-chat-backup";
const REGISTRY_PROVIDER = "groq";

let startedAt;
let triesAt;
const elapsed = () => Date.now() - startedAt;

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const failure = (status, message = STARTING) => json({ error: { message } }, status);
const events = (...list) =>
  new Response(
    list.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

const chatAnswer = (stream) => {
  const base = { id: "chatcmpl-1", created: 1, model: "gate-model" };
  if (!stream) {
    const message = { role: "assistant", content: ANSWER };
    return json({ ...base, choices: [{ index: 0, message, finish_reason: "stop" }] });
  }
  const chunk = {
    ...base,
    choices: [{ index: 0, delta: { content: ANSWER }, finish_reason: null }],
  };
  const finish = { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] };
  return new Response(
    `data: ${JSON.stringify(chunk)}\n\ndata: ${JSON.stringify(finish)}\n\ndata: [DONE]\n\n`,
    { headers: { "content-type": "text/event-stream" } },
  );
};

const claudeAnswer = (stream) => {
  const message = {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "gate-model",
    content: [],
    usage: { input_tokens: 1, output_tokens: 1 },
  };
  if (!stream) {
    return json({ ...message, content: [{ type: "text", text: ANSWER }], stop_reason: "end_turn" });
  }
  return events(
    { type: "message_start", message },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ANSWER } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } },
    { type: "message_stop" },
  );
};

function upstream(answer) {
  providerFetch.mockImplementation(async (url, init) => {
    triesAt.push(elapsed());
    return answer({
      url: String(url),
      headers: init.headers,
      stream: JSON.parse(init.body).stream,
    });
  });
}

const upstreamAnswering = (...replies) => {
  const queue = [...replies];
  upstream(() => (queue.length > 1 ? queue.shift() : queue[0])());
};

async function untilSettled(promise) {
  let settled = false;
  promise.then(
    () => (settled = true),
    () => (settled = true),
  );
  while (!settled) {
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(CLOCK_STEP_MS);
  }
  return promise;
}

async function advanceUntil(condition) {
  while (!condition()) {
    await new Promise((resolve) => setImmediate(resolve));
    await vi.advanceTimersByTimeAsync(CLOCK_STEP_MS);
  }
}

const post = (path, body, signal, headers = {}) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
    signal,
  });
const MESSAGES = [{ role: "user", content: "Open gate 2" }];
const send = (model, { path = "/v1/chat/completions", stream = false, signal } = {}) =>
  handleChat(post(path, { model, stream, max_tokens: 100, messages: MESSAGES }, signal));
const sendToGemini = (signal) => {
  const path = ["gates", "m:generateContent"];
  const contents = [{ role: "user", parts: [{ text: "Open gate 2" }] }];
  return geminiRoute.POST(post(`/v1beta/models/${path.join("/")}`, { contents }, signal), {
    params: Promise.resolve({ path }),
  });
};
const sendToOllama = (signal) =>
  ollamaRoute.POST(post("/v1/api/chat", { model: "gates/m", messages: MESSAGES }, signal));
const sendToCompact = (signal) =>
  compactRoute.POST(post("/v1/responses/compact", { model: "gates/m", input: "Open" }, signal));
const sendToPlayground = async (signal) => {
  const body = { model: "gates/m", keyId: "playground", messages: MESSAGES };
  const cookie = `auth_token=${await createDashboardAuthToken()}`;
  const headers = { cookie, "sec-fetch-site": "same-origin" };
  return playgroundRoute.POST(post("/api/dashboard/chat/completions", body, signal, headers));
};
const ask = (model, options) => untilSettled(send(model, options));

const addAccount = (provider, startupWaitSeconds, name = "first") =>
  db.createProviderConnection({
    provider,
    authType: "apikey",
    name,
    apiKey: `invented-${name}-key`,
    providerSpecificData: { baseUrl: `http://${provider}.invalid/v1`, startupWaitSeconds },
  });

const gaps = () => triesAt.slice(1).map((at, i) => at - triesAt[i]);

beforeAll(async () => {
  await db.updateSettings({ requireApiKey: false });
  for (const [id, type, prefix] of [
    [OPENAI, "openai-compatible", "gates"],
    [CLAUDE, "anthropic-compatible", "claude-gates"],
    [BACKUP, "openai-compatible", "backup"],
  ]) {
    const baseUrl = `http://${id}.invalid/v1`;
    await db.createProviderNode({ id, type, name: prefix, prefix, apiType: "chat", baseUrl });
  }
  await db.createCombo({ name: "gate-combo", models: ["gates/m", "backup/m"] });
  await db.createCombo({ name: "gates-only", models: ["gates/m"] });
  await db.createCombo({ name: "panel", models: ["gates/m", "backup/a", "backup/b"] });
  await db.createCombo({ name: "nested-panel", models: ["gates-only", "backup/a", "backup/b"] });
  await db.createCombo({ name: "slow-panel", models: ["gates/a", "gates/b"] });
  await db.createCombo({ name: "panel-in-panel", models: ["slow-panel", "backup/a", "backup/b"] });
  const fusion = { fallbackStrategy: "fusion", judgeModel: "backup/judge" };
  const fusionCombos = ["panel", "nested-panel", "slow-panel", "panel-in-panel"];
  await db.updateSettings({
    comboStrategies: Object.fromEntries(fusionCombos.map((name) => [name, fusion])),
  });
});

afterAll(settleRequestBackgroundWork);

beforeEach(async () => {
  for (const provider of [OPENAI, CLAUDE, BACKUP, REGISTRY_PROVIDER]) {
    await db.deleteProviderConnectionsByProvider(provider);
  }
  providerFetch.mockReset();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
  startedAt = Date.now();
  triesAt = [];
});

afterEach(() => vi.useRealTimers());

describe("a custom endpoint with a startup wait of 120 seconds", () => {
  it.each([
    ["OpenAI-compatible", OPENAI, "gates/m", "/v1/chat/completions", false, chatAnswer],
    ["OpenAI-compatible", OPENAI, "gates/m", "/v1/chat/completions", true, chatAnswer],
    ["Anthropic-compatible", CLAUDE, "claude-gates/m", "/v1/messages", false, claudeAnswer],
    ["Anthropic-compatible", CLAUDE, "claude-gates/m", "/v1/messages", true, claudeAnswer],
  ])(
    "gets the reply of an %s server that needs 90 seconds (%s, %s, %s, stream: %s)",
    async (_kind, provider, model, path, stream, answer) => {
      await addAccount(provider, 120);
      upstream(() => (elapsed() < 90 * SECOND ? failure(503) : answer(stream)));

      const response = await ask(model, { path, stream });

      expect(response.status).toBe(200);
      expect(await untilSettled(response.text())).toContain(ANSWER);
      expect(Math.min(...gaps())).toBeGreaterThanOrEqual(2 * SECOND);
    },
  );

  it("returns the 503 with the server's message when the wait is over", async () => {
    await addAccount(OPENAI, 120);
    upstream(() => failure(503));

    const response = await ask("gates/m");

    expect(response.status).toBe(503);
    expect((await response.json()).error.message).toContain(STARTING);
    const waited = triesAt.at(-1) - triesAt[0];
    expect(waited).toBeGreaterThan(115 * SECOND);
    expect(waited).toBeLessThanOrEqual(120 * SECOND);
  });

  it("releases the body of each 503 before the next try", async () => {
    await addAccount(OPENAI, 120);
    let openBodies = 0;
    let openAtNextTry = 0;
    upstream(() => {
      openAtNextTry = Math.max(openAtNextTry, openBodies);
      if (triesAt.length > 4) return chatAnswer(false);
      openBodies += 1;
      const cancel = () => {
        openBodies -= 1;
      };
      return new Response(new ReadableStream({ cancel }), { status: 503 });
    });

    expect((await ask("gates/m")).status).toBe(200);
    expect(openAtNextTry).toBe(0);
  });

  it("waits once when it has several API keys", async () => {
    for (const name of ["first", "second", "third"]) await addAccount(OPENAI, 120, name);
    upstream(() => failure(503));

    const response = await ask("gates/m");

    expect(response.status).toBe(503);
    const keys = providerFetch.mock.calls.map(([, { headers }]) => headers.Authorization);
    expect(new Set(keys).size).toBe(3);
    expect(keys.slice(-3).filter((key) => key !== keys[0])).toHaveLength(2);
    expect(triesAt.at(-1) - triesAt[0]).toBeLessThan(125 * SECOND);
  });

  it("holds the combo's next step back until the wait is over", async () => {
    await addAccount(OPENAI, 120);
    await addAccount(BACKUP);
    let backupAt = null;
    upstream(({ url }) => {
      if (!url.includes(BACKUP)) return failure(503);
      backupAt = elapsed();
      return chatAnswer(false);
    });

    const response = await ask("gate-combo");

    expect(response.status).toBe(200);
    expect(await response.text()).toContain(ANSWER);
    expect(backupAt).toBeGreaterThan(115 * SECOND);
  });

  it("gives a 502 during the wait its own three retries", async () => {
    await addAccount(OPENAI, 120);
    const starting = () => failure(503);
    const badGateway = () => failure(502, "Bad gateway.");
    upstreamAnswering(starting, starting, starting, starting, badGateway);

    const response = await ask("gates/m");

    expect((await response.json()).error.message).toContain("Bad gateway.");
    expect(triesAt).toHaveLength(8);
    expect(gaps().slice(-3)).toEqual([3 * SECOND, 3 * SECOND, 3 * SECOND]);
  });

  it("gives a network error during the wait its own three retries", async () => {
    await addAccount(OPENAI, 120);
    const refused = () => {
      throw new Error("ECONNREFUSED");
    };
    upstreamAnswering(() => failure(503), refused);

    await ask("gates/m");

    expect(triesAt).toHaveLength(5);
  });
});

describe("a client that disconnects between two tries", () => {
  it.each([
    ["a chat client, during the startup wait", 120, (signal) => send("gates/m", { signal })],
    ["a chat client, during the usual retries", 0, (signal) => send("gates/m", { signal })],
    ["a Gemini client", 0, sendToGemini],
    ["an Ollama client", 0, sendToOllama],
    ["a compaction request", 0, sendToCompact],
    ["the dashboard's Playground", 0, sendToPlayground],
  ])("ends the request without another try, account or cooldown: %s", async (_, wait, sendWith) => {
    const accounts = [await addAccount(OPENAI, wait), await addAccount(OPENAI, wait, "second")];
    upstream(() => failure(503));
    const client = new AbortController();

    const pending = sendWith(client.signal);
    await advanceUntil(() => triesAt.length === 3);
    await vi.advanceTimersByTimeAsync(SECOND);
    client.abort();
    const abortedAt = elapsed();
    await untilSettled(pending);

    expect(elapsed() - abortedAt).toBeLessThan(SECOND);
    await vi.advanceTimersByTimeAsync(60 * SECOND);
    expect(triesAt).toHaveLength(3);
    for (const { id } of accounts) {
      const account = await db.getProviderConnectionById(id);
      expect(account.testStatus).not.toBe("unavailable");
      expect(Object.keys(account).filter((key) => key.startsWith("modelLock_"))).toEqual([]);
    }
  });
});

it.each(["panel", "nested-panel", "panel-in-panel"])(
  "a fusion combo's member that is still starting stops once the others have answered: %s",
  async (combo) => {
    const accounts = [
      await addAccount(OPENAI, 120),
      await addAccount(OPENAI, 120, "second"),
      await addAccount(BACKUP),
    ];
    const gateTriesAt = [];
    upstream(({ url }) => {
      if (url.includes(BACKUP)) return chatAnswer(false);
      gateTriesAt.push(elapsed());
      return failure(503);
    });

    const response = await ask(combo);
    const answeredAt = elapsed();
    await vi.advanceTimersByTimeAsync(120 * SECOND);

    expect(response.status).toBe(200);
    expect(gateTriesAt.length).toBeGreaterThan(1);
    expect(gateTriesAt.at(-1)).toBeLessThanOrEqual(answeredAt);
    for (const { id } of accounts) {
      expect((await db.getProviderConnectionById(id)).testStatus).not.toBe("unavailable");
    }
  },
);

describe("the usual three retries of a 503, 2 seconds apart", () => {
  it.each([
    ["no startup wait", OPENAI, "gates/m", undefined],
    ["a startup wait of 0", OPENAI, "gates/m", 0],
    ["a negative startup wait", OPENAI, "gates/m", -5],
    ["text as startup wait", OPENAI, "gates/m", "120"],
    ["a provider that is no custom endpoint", REGISTRY_PROVIDER, "groq/m", 120],
  ])("stay with %s", async (_case, provider, model, startupWaitSeconds) => {
    await addAccount(provider, startupWaitSeconds);
    upstream(() => failure(503));

    const response = await ask(model);

    expect(response.status).toBe(503);
    expect(gaps()).toEqual([2 * SECOND, 2 * SECOND, 2 * SECOND]);
  });
});

it.each([1, 2])("a startup wait of %i seconds still gets a retry", async (seconds) => {
  await addAccount(OPENAI, seconds);
  upstreamAnswering(
    () => failure(503),
    () => chatAnswer(false),
  );

  expect((await ask("gates/m")).status).toBe(200);
  expect(gaps()).toEqual([2 * SECOND]);
});

it("a startup wait over 600 seconds counts as 600", async () => {
  await addAccount(OPENAI, 100_000);
  upstream(() => failure(503));

  expect((await ask("gates/m")).status).toBe(503);
  const waited = triesAt.at(-1) - triesAt[0];
  expect(waited).toBeGreaterThan(595 * SECOND);
  expect(waited).toBeLessThanOrEqual(600 * SECOND);
});
