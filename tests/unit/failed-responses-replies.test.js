import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
const saveRequestDetail = vi.fn(async () => {});
const saveRequestUsage = vi.fn(async () => {});
const appendRequestLog = vi.fn(async () => {});
const finishPending = vi.fn();
vi.mock("@/lib/usageDb.js", () => ({
  saveRequestDetail: (...args) => saveRequestDetail(...args),
  saveRequestUsage: (...args) => saveRequestUsage(...args),
  appendRequestLog: (...args) => appendRequestLog(...args),
  trackPendingRequest: () => ({ finish: finishPending, touch: () => {} }),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const db = await import("@/lib/db/index.js");
const { handleChat } = await import("../../src/sse/handlers/chat.js");
const geminiRoute = await import("../../src/app/api/v1beta/models/[...path]/route.js");
const ollamaRoute = await import("../../src/app/api/v1/api/chat/route.js");

const PROVIDER = "openai-compatible-responses-gates";
const MODEL = "gates/gate-model";
const COMBO = "gate-combo";
const BACKUP_MODEL = "gates/backup-model";
const FIRST_KEY = "invented-first-account-key";
const SECOND_KEY = "invented-second-account-key";
const PARTIAL_TEXT = "The gates op";
const ANSWER = "The gates open.";
const REASON = "Gate 2 is stuck.";

const message = (text) => ({
  type: "message",
  id: "msg_1",
  role: "assistant",
  content: [{ type: "output_text", text }],
});
const dataLine = (event) => `data: ${JSON.stringify(event)}\n\n`;
const namedEvent = (event) => `event: ${event.type}\n${dataLine(event)}`;
const reply = (text, endings, writeEvent = namedEvent) =>
  new Response(
    [
      { type: "response.created", response: { id: "resp_1" } },
      { type: "response.output_text.delta", item_id: "msg_1", delta: text },
      { type: "response.output_item.done", output_index: 0, item: message(text) },
      ...endings,
    ]
      .map(writeEvent)
      .join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

const failed = (error) => ({
  type: "response.failed",
  response: { id: "resp_1", status: "failed", error },
});
const failingReply = (error) => () => reply(PARTIAL_TEXT, [failed(error)]);
const completed = { type: "response.completed", response: { status: "completed" } };
const completeReply = () => reply(ANSWER, [completed]);

const FAILURES = [
  { ending: "response.failed", events: [failed({ code: "server_error", message: REASON })] },
  {
    ending: "an error event",
    events: [{ type: "error", code: "server_error", message: REASON }],
  },
  {
    ending: "an error event that wraps it",
    events: [{ type: "error", error: { message: REASON } }],
  },
  {
    ending: "an error event, then response.failed",
    events: [{ type: "error", message: REASON }, failed(null)],
  },
  {
    ending: "a response.done with the status failed",
    events: [{ type: "response.done", response: { status: "failed", error: { message: REASON } } }],
  },
];

const post = (path, body, headers = {}) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const MESSAGES = [{ role: "user", content: "Open gate 2" }];
const CONTENTS = [{ role: "user", parts: [{ text: "Open gate 2" }] }];

const askAsChat = (model = MODEL) =>
  handleChat(post("/v1/chat/completions", { model, messages: MESSAGES }));
const CLIENTS = [
  ["a chat client", askAsChat],
  [
    "a Claude client",
    () => handleChat(post("/v1/messages", { model: MODEL, max_tokens: 100, messages: MESSAGES })),
  ],
  ["a Responses client", () => handleChat(post("/v1/responses", { model: MODEL, input: "Open" }))],
  [
    "an Antigravity client",
    () =>
      handleChat(
        post(
          "/v1/chat/completions",
          { model: MODEL, userAgent: "antigravity", request: { contents: CONTENTS } },
          { accept: "application/json" },
        ),
      ),
  ],
  [
    "a Gemini client",
    () => {
      const path = `${MODEL}:generateContent`;
      return geminiRoute.POST(post(`/v1beta/models/${path}`, { contents: CONTENTS }), {
        params: Promise.resolve({ path: path.split("/") }),
      });
    },
  ],
  [
    "an Ollama client",
    () =>
      ollamaRoute.POST(post("/v1/api/chat", { model: MODEL, stream: false, messages: MESSAGES })),
  ],
];

const errorMessage = ({ error }) => error.message ?? error;
const keysSent = () =>
  providerFetch.mock.calls.map(([, { headers }]) => headers.Authorization.replace(/^Bearer /, ""));
const modelsSent = () => providerFetch.mock.calls.map(([, { body }]) => JSON.parse(body).model);

const addAccount = (name, apiKey, state = {}) =>
  db.createProviderConnection({
    provider: PROVIDER,
    authType: "apikey",
    name,
    apiKey,
    providerSpecificData: { baseUrl: "http://provider.invalid/v1", apiType: "responses" },
    ...state,
  });

beforeAll(async () => {
  await db.updateSettings({ requireApiKey: false });
  await db.createProviderNode({
    id: PROVIDER,
    type: "openai-compatible",
    name: "Gates",
    prefix: "gates",
    apiType: "responses",
    baseUrl: "http://provider.invalid/v1",
  });
  await db.createCombo({ name: COMBO, models: [MODEL, BACKUP_MODEL] });
});

afterAll(settleRequestBackgroundWork);

beforeEach(async () => {
  await db.deleteProviderConnectionsByProvider(PROVIDER);
  vi.clearAllMocks();
  providerFetch.mockReset();
});

describe.each(CLIENTS)("%s whose whole reply fails", (_client, ask) => {
  it.each(FAILURES)("gets the provider's error after $ending", async ({ events }) => {
    await addAccount("first", FIRST_KEY);
    providerFetch.mockImplementation(async () => reply(PARTIAL_TEXT, events));

    const response = await ask();

    expect(response.status).toBe(503);
    const body = await response.json();
    expect(errorMessage(body)).toContain(REASON);
    expect(JSON.stringify(body)).not.toContain(PARTIAL_TEXT);
  });

  it("gets status 400 when the request itself caused the error", async () => {
    await addAccount("first", FIRST_KEY);
    providerFetch.mockImplementation(
      failingReply({ code: "context_length_exceeded", message: REASON }),
    );

    const response = await ask();

    expect(response.status).toBe(400);
    expect(errorMessage(await response.json())).toContain(REASON);
  });

  it("gets the reply of the next account", async () => {
    await addAccount("first", FIRST_KEY);
    await addAccount("second", SECOND_KEY);
    providerFetch
      .mockImplementationOnce(failingReply({ message: REASON }))
      .mockImplementationOnce(completeReply);

    const response = await ask();

    expect(response.status).toBe(200);
    expect(await response.text()).toContain(ANSWER);
    expect(new Set(keysSent())).toEqual(new Set([FIRST_KEY, SECOND_KEY]));
  });
});

describe("a reply whose events have no event: line", () => {
  it("is an error when it fails", async () => {
    await addAccount("first", FIRST_KEY);
    providerFetch.mockImplementation(async () =>
      reply(PARTIAL_TEXT, [failed({ code: "invalid_prompt", message: REASON })], dataLine),
    );

    const response = await askAsChat();

    expect(response.status).toBe(400);
    expect(errorMessage(await response.json())).toContain(REASON);
  });

  it("reaches the client when it completes", async () => {
    await addAccount("first", FIRST_KEY);
    providerFetch.mockImplementation(async () => reply(ANSWER, [completed], dataLine));

    const response = await askAsChat();

    expect(response.status).toBe(200);
    expect((await response.json()).choices[0].message.content).toBe(ANSWER);
  });
});

it("a failure without an error still counts as one", async () => {
  await addAccount("first", FIRST_KEY);
  providerFetch.mockImplementation(failingReply(null));

  const response = await askAsChat();

  expect(response.status).toBe(503);
  expect(errorMessage(await response.json())).toContain("[502]: Bad gateway");
});

it("an account key in the error reaches neither the client, the stored request nor the log", async () => {
  await addAccount("first", FIRST_KEY);
  const printed = ["log", "warn", "error"].map((method) =>
    vi.spyOn(console, method).mockImplementation(() => {}),
  );
  providerFetch.mockImplementation(
    failingReply({ code: "server_error", message: `${REASON} Key: ${FIRST_KEY}` }),
  );

  const answered = await (await askAsChat()).text();
  await vi.waitFor(() => expect(saveRequestDetail).toHaveBeenCalled());

  expect(answered).toContain(REASON);
  expect(answered).not.toContain(FIRST_KEY);
  const [account] = await db.getProviderConnections({ provider: PROVIDER });
  expect(account.lastError).toContain(REASON);
  expect(account.lastError).not.toContain(FIRST_KEY);
  expect(JSON.stringify(saveRequestDetail.mock.calls)).not.toContain(FIRST_KEY);
  const lines = JSON.stringify(printed.flatMap((spy) => spy.mock.calls));
  printed.forEach((spy) => spy.mockRestore());
  expect(lines).toContain(REASON);
  expect(lines).not.toContain(FIRST_KEY);
});

it("a failed attempt is recorded as failed and leaves the account's error state", async () => {
  const lastError = "An earlier error";
  await addAccount("first", FIRST_KEY, { testStatus: "unavailable", lastError });
  providerFetch.mockImplementation(
    failingReply({ code: "context_length_exceeded", message: REASON }),
  );

  await askAsChat();
  await vi.waitFor(() => expect(saveRequestDetail).toHaveBeenCalled());

  const details = saveRequestDetail.mock.calls.map(([detail]) => detail);
  expect(details).toEqual([
    expect.objectContaining({
      status: "error",
      response: expect.objectContaining({ error: REASON, status: 400 }),
    }),
  ]);
  expect(appendRequestLog.mock.calls.map(([{ status }]) => status)).toEqual([
    "PENDING",
    "FAILED 400",
  ]);
  expect(finishPending.mock.calls[0]).toEqual([true]);
  expect(saveRequestUsage).not.toHaveBeenCalled();
  const [account] = await db.getProviderConnections({ provider: PROVIDER });
  expect(account).toMatchObject({ testStatus: "unavailable", lastError });
});

it("the next model of a combo is tried when no account is left", async () => {
  await addAccount("first", FIRST_KEY);
  providerFetch
    .mockImplementationOnce(failingReply({ code: "server_error", message: REASON }))
    .mockImplementationOnce(completeReply);

  const response = await askAsChat(COMBO);

  expect(response.status).toBe(200);
  expect((await response.json()).choices[0].message.content).toBe(ANSWER);
  expect(modelsSent()).toEqual(["gate-model", "backup-model"]);
});

describe("the status of a failed reply", () => {
  it.each([
    [429, { code: "rate_limit_exceeded" }],
    [429, { code: "429" }],
    [429, { type: "rate_limit_error" }],
    [429, { type: "usage_limit_reached" }],
    [429, { type: "insufficient_quota", code: "insufficient_quota" }],
    [401, { type: "invalid_request_error", code: "invalid_api_key" }],
    [502, { code: "server_error" }],
    [502, { type: "server_error", code: "server_error" }],
    [502, { code: "gate_stuck" }],
    [502, { type: "server_error", code: "gate_stuck" }],
    [429, { type: "server_error", code: "rate_limit_exceeded" }],
    [429, { type: "insufficient_quota", code: "billing_hard" }],
    [429, { type: "usage_limit_reached", code: "" }],
    [502, {}],
    [503, { code: "server_is_overloaded" }],
  ])("is %i for %o, which puts the account on cooldown", async (status, error) => {
    await addAccount("first", FIRST_KEY);
    providerFetch.mockImplementation(failingReply({ ...error, message: REASON }));

    await askAsChat();

    const [account] = await db.getProviderConnections({ provider: PROVIDER });
    expect(account).toMatchObject({ testStatus: "unavailable", errorCode: status });
  });

  const codeless = { type: "error", message: REASON };
  it.each([
    {
      reported: "an error event that wraps its error",
      events: [{ type: "error", status: 429, error: { message: REASON } }],
    },
    {
      reported: "response.failed after an error event without a code",
      events: [codeless, failed({ code: "rate_limit_exceeded", message: "Rate" })],
    },
    {
      reported: "response.failed after an error event with a less exact status",
      events: [{ ...codeless, status: 500 }, failed({ code: "rate_limit_exceeded" })],
    },
    {
      reported: "an error event after response.failed without an error",
      events: [failed(null), { ...codeless, code: "rate_limit_exceeded" }],
    },
  ])("is read from $reported", async ({ events }) => {
    await addAccount("first", FIRST_KEY);
    providerFetch.mockImplementation(async () => reply(PARTIAL_TEXT, events));

    const response = await askAsChat();

    expect(errorMessage(await response.json())).toContain(`[429]: ${REASON}`);
  });

  it.each([
    { code: "context_length_exceeded" },
    { code: "invalid_prompt" },
    { type: "invalid_request_error", code: null },
    { type: "invalid_request_error", code: "string_above_max_length" },
  ])("is 400 for %o, without a cooldown", async (error) => {
    await addAccount("first", FIRST_KEY);
    providerFetch.mockImplementation(failingReply({ ...error, message: REASON }));

    const response = await askAsChat();

    expect(response.status).toBe(400);
    const [account] = await db.getProviderConnections({ provider: PROVIDER });
    expect(account.errorCode ?? null).toBeNull();
    expect(Object.keys(account).filter((key) => key.startsWith("modelLock_"))).toEqual([]);
  });
});
