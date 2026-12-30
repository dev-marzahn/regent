import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { usageDbWithoutStorage } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
const appendRequestLog = vi.fn(async () => {});
const saveRequestDetail = vi.fn(async () => {});
vi.mock("@/lib/usageDb.js", () => ({
  ...usageDbWithoutStorage(),
  appendRequestLog: (...args) => appendRequestLog(...args),
  saveRequestDetail: (...args) => saveRequestDetail(...args),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: (...args) => providerFetch(...args),
}));
vi.mock("../../open-sse/services/opencodeTlsClient.js", async (importOriginal) => ({
  ...(await importOriginal()),
  opencodeTlsFetch: (...args) => providerFetch(...args),
}));
vi.mock("../../open-sse/services/qoderModels.js", () => ({
  getQoderModelConfig: async () => ({ key: "auto", max_output_tokens: 32 }),
  resolveQoderModels: vi.fn(),
  isQoderPat: () => false,
  resolveQoderCredentials: vi.fn(),
}));

const { getExecutor } = await import("../../open-sse/executors/index.js");
const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { handleComboChat } = await import("../../open-sse/services/combo.js");
const { CursorExecutor } = await import("../../open-sse/executors/cursor.js");

const MESSAGES = [{ role: "user", content: "Open gate 2" }];
const log = { info() {}, warn() {}, debug() {}, error() {} };

const eventStream = (text) =>
  new Response(text, { headers: { "content-type": "text/event-stream" } });
const refusal = (status, body = {}) => new Response(JSON.stringify(body), { status });
const overloadedCodex = {
  type: "error",
  error: { type: "service_unavailable_error", code: "server_is_overloaded", message: "Overloaded" },
};
const queuedQoder = {
  statusCodeValue: 403,
  body: JSON.stringify({ code: "10605", message: JSON.stringify({ isQueued: true }) }),
};

const RETRIED_REPLIES = [
  ["groq", "m", { messages: MESSAGES }, () => refusal(503)],
  ["codex", "gpt-5.5", { input: [] }, () => refusal(200, overloadedCodex)],
  [
    "commandcode",
    "m",
    { params: { messages: MESSAGES } },
    () => new Response(`${JSON.stringify({ type: "error", error: "server overloaded" })}\n`),
  ],
  [
    "opencode",
    "deepseek-v4.1-flash-free",
    { messages: MESSAGES },
    () => refusal(429, { error: "The inference service is overloaded." }),
  ],
  [
    "qoder",
    "auto",
    { messages: MESSAGES },
    () => eventStream(`data: ${JSON.stringify(queuedQoder)}\n\n`),
  ],
];

const credentials = () => ({
  accessToken: "invented-token",
  apiKey: "invented-key",
  providerSpecificData: { userId: "invented-user", machineId: "a".repeat(64) },
});

const iflowRequest = () => ({
  body: { model: "iflow/m", messages: MESSAGES },
  modelInfo: { provider: "iflow", model: "m" },
  credentials: credentials(),
  clientRawRequest: { endpoint: "/v1/chat/completions", headers: {} },
});

const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

async function outcomeOfDisconnecting(run, requestsSent) {
  const client = new AbortController();
  const outcome = Promise.resolve(run(client.signal)).then(
    (value) => ({ value }),
    (error) => ({ error }),
  );
  await vi.waitUntil(async () => {
    await nextTurn();
    return requestsSent() > 0 && vi.getTimerCount() > 0;
  });
  for (let turn = 0; turn < 20; turn++) await nextTurn();
  const sent = requestsSent();
  client.abort();
  const result = await outcome;
  await vi.advanceTimersByTimeAsync(60_000);
  expect(requestsSent()).toBe(sent);
  return result;
}

const fetches = () => providerFetch.mock.calls.length;

function expectOneRecordOfTheAbortedAttempt() {
  const loggedStatuses = appendRequestLog.mock.calls.map(([entry]) => entry.status);
  expect(loggedStatuses).toEqual(["PENDING", "FAILED 499"]);
  expect(saveRequestDetail).toHaveBeenCalledTimes(1);
  const [stored] = saveRequestDetail.mock.calls[0];
  expect(stored).toMatchObject({ provider: "iflow", status: "error", response: { status: 499 } });
  expect(stored.providerRequest.messages).toEqual(MESSAGES);
}

beforeEach(() => {
  providerFetch.mockReset();
  appendRequestLog.mockClear();
  saveRequestDetail.mockClear();
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

describe("a client that disconnects during a retry delay", () => {
  it.each(RETRIED_REPLIES)("ends it for %s", async (provider, model, body, reply) => {
    providerFetch.mockImplementation(async () => reply());

    const { error } = await outcomeOfDisconnecting(
      (retrySignal) =>
        getExecutor(provider).execute({
          model,
          body: structuredClone(body),
          stream: true,
          credentials: credentials(),
          log,
          retrySignal,
        }),
      fetches,
    );

    expect(error?.name).toBe("AbortError");
  });

  it("ends it for Kiro's second endpoint, whose failures fall back otherwise", async () => {
    providerFetch.mockImplementation(async () =>
      refusal(429, { reason: "USER_REQUEST_RATE_EXCEEDED" }),
    );
    const currentMessage = { userInputMessage: { content: "Open gate 2", modelId: "m" } };

    const { error } = await outcomeOfDisconnecting(
      (retrySignal) =>
        getExecutor("kiro").execute({
          model: "m",
          body: { conversationState: { currentMessage } },
          stream: true,
          credentials: credentials(),
          log,
          retrySignal,
        }),
      fetches,
    );

    expect(error?.name).toBe("AbortError");
    expect(String(providerFetch.mock.calls.at(-1)[0])).toContain("/v1/responses");
  });

  it("ends it for Cursor before the second session opens", async () => {
    const executor = new CursorExecutor();
    const open = vi.spyOn(executor, "openAgentHttp2Stream").mockImplementation(async () => ({
      responseHeaders: Promise.resolve({ ":status": 200 }),
      write() {},
      end() {},
      close() {},
      read: async () => ({ done: true }),
    }));

    const { error } = await outcomeOfDisconnecting(
      (retrySignal) =>
        executor.execute({
          model: "gpt-5.2",
          body: { messages: Array.from({ length: 90 }, () => MESSAGES[0]) },
          stream: false,
          credentials: credentials(),
          log,
          retrySignal,
        }),
      () => open.mock.calls.length,
    );

    expect(error?.name).toBe("AbortError");
    expect(open).toHaveBeenCalledTimes(1);
  });

  it("gets 499, not the earlier 401, when the token was refreshed before the retries", async () => {
    vi.spyOn(getExecutor("iflow"), "refreshCredentials").mockResolvedValue({ accessToken: "new" });
    providerFetch.mockImplementation(async () => refusal(503));
    providerFetch.mockImplementationOnce(async () => refusal(401));

    const { value } = await outcomeOfDisconnecting(
      (retrySignal) => handleChatCore({ ...iflowRequest(), retrySignal }),
      () => Math.max(0, fetches() - 1),
    );

    expect(value.status).toBe(499);
  });

  it("ends it between two token refreshes", async () => {
    const refresh = vi.spyOn(getExecutor("iflow"), "refreshCredentials").mockResolvedValue(null);
    providerFetch.mockImplementation(async () => refusal(401));

    const { value } = await outcomeOfDisconnecting(
      (retrySignal) => handleChatCore({ ...iflowRequest(), retrySignal }),
      () => fetches() + refresh.mock.calls.length,
    );

    expect(value.status).toBe(499);
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(fetches()).toBe(1);
    expectOneRecordOfTheAbortedAttempt();
  });

  it("ends it, and stores the attempt, after the provider refused stream_options", async () => {
    providerFetch.mockImplementation(async () => refusal(503));
    providerFetch.mockImplementationOnce(async () =>
      refusal(400, { error: { message: "Unknown field: stream_options" } }),
    );
    const request = iflowRequest();
    request.body.stream = true;

    const { value } = await outcomeOfDisconnecting(
      (retrySignal) => handleChatCore({ ...request, retrySignal }),
      () => Math.max(0, fetches() - 1),
    );

    expect(value.status).toBe(499);
    expectOneRecordOfTheAbortedAttempt();
  });

  it.each([
    ["last", ["groq/a"]],
    ["next", ["groq/a", "groq/b"]],
  ])("ends a combo's pause before its %s step", async (_position, models) => {
    const shortCooldown = { error: { message: "Request not allowed" } };
    const handleSingleModel = vi.fn(async () => refusal(503, shortCooldown));

    const { value } = await outcomeOfDisconnecting(
      (signal) =>
        handleComboChat({
          body: { messages: MESSAGES },
          models,
          handleSingleModel,
          log,
          signal,
        }),
      () => handleSingleModel.mock.calls.length,
    );

    expect(value.status).toBe(499);
    expect(handleSingleModel).toHaveBeenCalledTimes(1);
  });
});

it("a client that leaves during a token refresh sends nothing more, and the token is stored", async () => {
  const client = new AbortController();
  vi.spyOn(getExecutor("iflow"), "refreshCredentials").mockImplementation(async () => {
    client.abort();
    return { accessToken: "new" };
  });
  providerFetch.mockImplementation(async () => refusal(401));
  const onCredentialsRefreshed = vi.fn();

  const result = await handleChatCore({
    ...iflowRequest(),
    retrySignal: client.signal,
    onCredentialsRefreshed,
  });

  expect(result.status).toBe(499);
  expect(fetches()).toBe(1);
  expect(onCredentialsRefreshed).toHaveBeenCalledWith({ accessToken: "new" });
  expectOneRecordOfTheAbortedAttempt();
});
