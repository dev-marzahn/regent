import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fetchMock = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

function sseCompletion() {
  return new Response(
    'data: {"id":"c1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"role":"assistant","content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

function jsonCompletion() {
  return new Response(
    JSON.stringify({
      id: "c1",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function ndjsonCompletion() {
  return new Response(
    `${JSON.stringify({ type: "text-delta", text: "hi" })}\n${JSON.stringify({ type: "finish", finishReason: "stop" })}\n`,
    { status: 200, headers: { "content-type": "application/x-ndjson" } },
  );
}

function runJsonChat(provider, model, body) {
  return handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-test", accessToken: "tok-test" },
    clientRawRequest: {
      endpoint: "/v1/chat/completions",
      body,
      headers: { accept: "application/json" },
    },
    connectionId: "test-connection",
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
  });
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe("forceStream provider behaviour", () => {
  it.each([
    ["openai", "gpt-4.1", undefined],
    ["openai", "gpt-4.1", false],
    ["codex", "gpt-5.3-codex", false],
  ])(
    "streams upstream for JSON clients on %s (%s) when body.stream is %s",
    async (provider, model, bodyStream) => {
      fetchMock.mockResolvedValue(sseCompletion());
      const body = {
        model,
        messages: [{ role: "user", content: "hello" }],
        ...(bodyStream !== undefined ? { stream: bodyStream } : {}),
      };

      await runJsonChat(provider, model, body);

      expect(fetchMock).toHaveBeenCalledTimes(1);
      const [, init] = fetchMock.mock.calls[0];
      expect(init.headers.Accept).toBe("text/event-stream");
      expect(JSON.parse(init.body).stream).toBe(true);
    },
  );

  it("streams upstream with params.stream:true for JSON clients on commandcode", async () => {
    fetchMock.mockResolvedValue(ndjsonCompletion());
    const body = {
      model: "deepseek/deepseek-v4.1-flash",
      messages: [{ role: "user", content: "hello" }],
      stream: false,
    };

    await runJsonChat("commandcode", "deepseek/deepseek-v4.1-flash", body);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(init.headers.Accept).toBe("text/event-stream");
    expect(JSON.parse(init.body).params.stream).toBe(true);
  });

  it("keeps stream:false upstream for a non-forced provider", async () => {
    fetchMock.mockResolvedValue(jsonCompletion());
    const body = {
      model: "deepseek-v4-pro",
      messages: [{ role: "user", content: "hello" }],
      stream: false,
    };

    await runJsonChat("deepseek", "deepseek-v4-pro", body);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0];
    expect(JSON.parse(init.body).stream).toBe(false);
  });
});
