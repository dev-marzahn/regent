import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { forgetStreamUsageRejections } from "../../open-sse/translator/concerns/streamUsage.js";

const { executorState } = vi.hoisted(() => ({
  executorState: { current: null },
}));

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
  trackPendingRequest: vi.fn(),
}));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => executorState.current,
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

function makeRecordingExecutor(responses, { refreshedToken = "refreshed-tok" } = {}) {
  const calls = [];
  let index = 0;
  return {
    calls,
    executor: {
      noAuth: false,
      needsRefresh: () => false,
      refreshCredentials: vi.fn(async () => ({ accessToken: refreshedToken })),
      execute: vi.fn(async (params) => {
        calls.push({
          providerSessionId: params.providerSessionId,
          clientTool: params.clientTool,
          hasStreamOptions: params.body?.stream_options !== undefined,
        });
        const response = responses[Math.min(index++, responses.length - 1)]();
        return {
          response,
          url: "http://fake.test/v1/chat/completions",
          headers: {},
          transformedBody: params.body,
        };
      }),
    },
  };
}

function okJsonResponse() {
  return new Response(
    JSON.stringify({
      id: "chatcmpl-1",
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "hi" }, finish_reason: "stop" }],
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

function okSseResponse() {
  return new Response(
    'data: {"id":"chatcmpl-1","object":"chat.completion.chunk","choices":[{"index":0,"delta":{"content":"hi"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n',
    { status: 200, headers: { "content-type": "text/event-stream" } },
  );
}

beforeEach(() => {
  forgetStreamUsageRejections();
  executorState.current = null;
});

describe("handleChatCore providerSessionId and clientTool forwarding", () => {
  it("forwards providerSessionId and clientTool to both initial and 401 token-refresh retry execute calls", async () => {
    const { calls, executor } = makeRecordingExecutor([
      () => new Response(JSON.stringify({ error: "unauthorized" }), { status: 401 }),
      okJsonResponse,
    ]);
    executorState.current = executor;

    const body = {
      model: "fake-model",
      messages: [{ role: "user", content: "hi" }],
      stream: false,
    };
    const result = await handleChatCore({
      body,
      modelInfo: { provider: "openai-compatible-chat-fake", model: "fake-model" },
      credentials: {
        accessToken: "expired-tok",
        providerSpecificData: { baseUrl: "http://fake.test/v1" },
      },
      clientRawRequest: {
        endpoint: "/v1/chat/completions",
        body,
        headers: {
          "x-session-id": "conv-refresh-1",
          "user-agent": "claude-cli/1.0.0",
        },
      },
      connectionId: "conn-refresh",
    });

    expect(result.success).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0].providerSessionId).toBe("conv-refresh-1");
    expect(calls[0].clientTool).toBe("claude");
    expect(calls[1].providerSessionId).toBe("conv-refresh-1");
    expect(calls[1].clientTool).toBe("claude");
  });

  it("forwards providerSessionId and clientTool to the stream_options rejection retry execute call", async () => {
    const { calls, executor } = makeRecordingExecutor([
      () =>
        new Response(JSON.stringify({ error: { message: "Unknown parameter: stream_options" } }), {
          status: 400,
          headers: { "content-type": "application/json" },
        }),
      okSseResponse,
    ]);
    executorState.current = executor;

    const body = { model: "fake-model", messages: [{ role: "user", content: "hi" }], stream: true };
    const result = await handleChatCore({
      body,
      modelInfo: { provider: "openai-compatible-chat-fake", model: "fake-model" },
      credentials: { apiKey: "sk-test", providerSpecificData: { baseUrl: "http://fake.test/v1" } },
      clientRawRequest: {
        endpoint: "/v1/chat/completions",
        body,
        headers: {
          "x-session-id": "conv-stream-1",
          "user-agent": "claude-cli/1.0.0",
        },
      },
      connectionId: "conn-stream",
    });

    expect(result.success).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[0]).toEqual({
      providerSessionId: "conv-stream-1",
      clientTool: "claude",
      hasStreamOptions: true,
    });
    expect(calls[1]).toEqual({
      providerSessionId: "conv-stream-1",
      clientTool: "claude",
      hasStreamOptions: false,
    });
  });
});
