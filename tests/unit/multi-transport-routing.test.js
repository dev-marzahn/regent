import { describe, it, expect, vi, beforeEach } from "vite-plus/test";

const { executeMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
}));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => ({
    noAuth: true,
    execute: executeMock,
    refreshCredentials: vi.fn().mockResolvedValue(null),
  }),
}));

vi.mock("../../open-sse/utils/requestLogger.js", () => ({
  createRequestLogger: async () => ({
    logClientRawRequest: vi.fn(),
    logRawRequest: vi.fn(),
    logTargetRequest: vi.fn(),
    logProviderResponse: vi.fn(),
    logConvertedResponse: vi.fn(),
    logError: vi.fn(),
  }),
}));

vi.mock("../../open-sse/utils/stream.js", () => ({
  COLORS: { red: "", reset: "" },
  createPassthroughStreamWithLogger: vi.fn(() => new TransformStream()),
}));

vi.mock("uuid", () => ({
  v4: () => "00000000-0000-4000-8000-000000000000",
}));

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

vi.mock("../../open-sse/translator/concerns/image.js", () => ({
  encodeDataUri: (mimeType, base64) => `data:${mimeType};base64,${base64}`,
  parseDataUri: (url) => {
    const m = /^data:([^;]+);base64,(.*)$/.exec(url);
    return m ? { mimeType: m[1], base64: m[2] } : null;
  },
  fetchImageAsBase64: async () => null,
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const OPENCODE_GO_BASE = "https://opencode.ai/inference/go";
const OPENCODE_GO_ENDPOINTS = {
  openai: `${OPENCODE_GO_BASE}/openai/v1/chat/completions`,
  claude: `${OPENCODE_GO_BASE}/anthropic/v1/messages`,
  "openai-responses": `${OPENCODE_GO_BASE}/openai/v1/responses`,
};

const RESPONSE_BY_FORMAT = {
  claude: {
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "test",
    content: [{ type: "text", text: "ok" }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 1, output_tokens: 1 },
  },
  openai: {
    id: "chatcmpl-1",
    object: "chat.completion",
    model: "test",
    choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  },
  "openai-responses": {
    id: "resp_1",
    object: "response",
    created_at: 0,
    status: "completed",
    model: "test",
    output: [
      {
        type: "message",
        id: "msg_1",
        role: "assistant",
        status: "completed",
        content: [{ type: "output_text", text: "ok", annotations: [] }],
      },
    ],
  },
};

async function routeOpencodeGo(model, sourceFormat, bodyOverrides = {}) {
  executeMock.mockResolvedValueOnce({
    response: new Response(
      JSON.stringify(RESPONSE_BY_FORMAT[sourceFormat] || RESPONSE_BY_FORMAT.openai),
      { status: 200, headers: { "content-type": "application/json" } },
    ),
    url: OPENCODE_GO_ENDPOINTS[sourceFormat] || OPENCODE_GO_ENDPOINTS.openai,
    headers: {},
    transformedBody: null,
  });

  const result = await handleChatCore({
    body: {
      model: `opencode-go/${model}`,
      stream: false,
      max_tokens: 16,
      messages: [{ role: "user", content: "hi" }],
      ...bodyOverrides,
    },
    modelInfo: { provider: "opencode-go", model },
    credentials: { apiKey: "test-key", providerSpecificData: {} },
    connectionId: "ocg-route-test",
    sourceFormatOverride: sourceFormat,
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
  });

  const { credentials: creds, body: sentBody } = executeMock.mock.calls.at(-1)[0];
  return { result, runtimeTransport: creds.runtimeTransport ?? null, sentBody };
}

describe("multi-transport routing", () => {
  beforeEach(() => {
    executeMock.mockReset();
  });

  it("keeps MiniMax-M3 OpenAI image blocks on the matching OpenAI transport", async () => {
    executeMock.mockResolvedValueOnce({
      response: new Response(JSON.stringify(RESPONSE_BY_FORMAT.openai), {
        status: 200,
        headers: { "content-type": "application/json" },
      }),
      url: "https://api.minimaxi.com/v1/chat/completions",
      headers: {},
      transformedBody: {},
    });

    const imageBlock = {
      type: "image_url",
      image_url: { url: "data:image/png;base64,AAAB" },
    };
    const body = {
      model: "minimax-cn/MiniMax-M3",
      stream: false,
      messages: [
        {
          role: "user",
          content: [{ type: "text", text: "Describe this image" }, imageBlock],
        },
      ],
    };

    const result = await handleChatCore({
      body,
      modelInfo: { provider: "minimax-cn", model: "MiniMax-M3" },
      credentials: { apiKey: "test-api-key", providerSpecificData: {} },
      clientRawRequest: {
        endpoint: "/v1/chat/completions",
        body,
        headers: { accept: "application/json" },
      },
      connectionId: "test-connection",
      log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    });

    expect(result.success).toBe(true);
    expect(executeMock).toHaveBeenCalledTimes(1);
    const dispatched = executeMock.mock.calls[0][0];
    expect(dispatched.body.messages[0].content).toContainEqual(imageBlock);
    expect(dispatched.body).not.toHaveProperty("system");
    expect(dispatched.credentials.runtimeTransport.format).toBe("openai");
  });

  it("routes every opencode-go DeepSeek model and suffix variant to the matching client wire endpoint", async () => {
    const models = ["deepseek-v4-flash", "deepseek-v4-pro", "deepseek-v4.1-flash"];
    const suffixes = ["", "(max)"];
    const formats = ["openai", "claude", "openai-responses"];
    for (const model of models) {
      for (const suffix of suffixes) {
        for (const fmt of formats) {
          const { result, runtimeTransport } = await routeOpencodeGo(`${model}${suffix}`, fmt);
          expect(result.success, `${model}${suffix} via ${fmt}`).toBe(true);
          expect(runtimeTransport?.baseUrl, `${model}${suffix} via ${fmt}`).toBe(
            OPENCODE_GO_ENDPOINTS[fmt],
          );
        }
      }
    }
  });

  it("uses Claude adaptive thinking for every effort suffix on opencode-go DeepSeek /messages", async () => {
    for (const effort of ["low", "high", "max"]) {
      const { result, runtimeTransport, sentBody } = await routeOpencodeGo(
        `deepseek-v4.1-flash(${effort})`,
        "claude",
        { max_tokens: 4096, thinking: { type: "enabled", budget_tokens: 1024 } },
      );
      expect(result.success, effort).toBe(true);
      expect(runtimeTransport.baseUrl, effort).toBe(OPENCODE_GO_ENDPOINTS.claude);
      expect(sentBody.thinking, effort).toEqual({ type: "adaptive" });
      expect(sentBody.output_config, effort).toEqual({ effort });
      expect(sentBody.reasoning_effort, effort).toBeUndefined();
      expect(sentBody.reasoning, effort).toBeUndefined();
    }
  });

  it("preserves explicit thinking disabled, explicit Claude effort, and OpenAI/Responses reasoning wires", async () => {
    const disabled = await routeOpencodeGo("deepseek-v4.1-flash", "claude", {
      thinking: { type: "disabled" },
    });
    expect(disabled.sentBody.thinking).toEqual({ type: "disabled" });
    expect(disabled.sentBody.output_config).toBeUndefined();
    expect(disabled.sentBody.reasoning_effort).toBeUndefined();

    const explicitEffort = await routeOpencodeGo("deepseek-v4.1-flash", "claude", {
      thinking: { type: "adaptive" },
      output_config: { effort: "max" },
    });
    expect(explicitEffort.sentBody.thinking).toEqual({ type: "adaptive" });
    expect(explicitEffort.sentBody.output_config).toEqual({ effort: "max" });

    const chatWire = await routeOpencodeGo("deepseek-v4.1-flash(high)", "openai");
    expect(chatWire.sentBody.thinking).toEqual({ type: "enabled" });
    expect(chatWire.sentBody.reasoning_effort).toBe("high");
    expect(chatWire.sentBody.output_config).toBeUndefined();

    const responsesWire = await routeOpencodeGo("deepseek-v4.1-flash(max)", "openai-responses");
    expect(responsesWire.sentBody.reasoning).toMatchObject({ effort: "max" });
    expect(responsesWire.sentBody.reasoning_effort).toBeUndefined();
    expect(responsesWire.sentBody.output_config).toBeUndefined();
  });

  it("blocks unsupported transports even with a thinking suffix, while keeping declared transports", async () => {
    const glm = await routeOpencodeGo("glm-5.2(max)", "claude");
    expect(glm.result.success).toBe(true);
    expect(glm.runtimeTransport).toBeNull();

    const kimi = await routeOpencodeGo("kimi-k2.6(max)", "openai-responses");
    expect(kimi.result.success).toBe(true);
    expect(kimi.runtimeTransport).toBeNull();

    const minimaxClaude = await routeOpencodeGo("minimax-m3(max)", "claude");
    expect(minimaxClaude.result.success).toBe(true);
    expect(minimaxClaude.runtimeTransport?.baseUrl).toBe(OPENCODE_GO_ENDPOINTS.claude);

    const minimaxResponses = await routeOpencodeGo("minimax-m3(max)", "openai-responses");
    expect(minimaxResponses.result.success).toBe(true);
    expect(minimaxResponses.runtimeTransport).toBeNull();
  });

  it("pins claude-haiku-5-5 to /messages for every client wire", async () => {
    for (const fmt of ["claude", "openai", "openai-responses"]) {
      const { result, runtimeTransport } = await routeOpencodeGo("claude-haiku-5-5", fmt);
      expect(result.success, fmt).toBe(true);
      expect(runtimeTransport?.baseUrl, fmt).toBe(OPENCODE_GO_ENDPOINTS.claude);
    }
  });
});
