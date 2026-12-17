import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { CodexExecutor } from "../../open-sse/executors/codex.js";

const { executeMock, forcedSSEToJsonMock } = vi.hoisted(() => ({
  executeMock: vi.fn(),
  forcedSSEToJsonMock: vi.fn(),
}));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: () => ({
    noAuth: true,
    execute: executeMock,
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

vi.mock("@/lib/usageDb.js", () => ({
  trackPendingRequest: vi.fn(),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
}));

vi.mock("../../open-sse/handlers/chatCore/sseToJsonHandler.js", () => ({
  handleForcedSSEToJson: forcedSSEToJsonMock,
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

async function runPassthroughToCodex(model, reasoning) {
  const body = {
    model,
    input: [{ role: "user", content: "hello" }],
    stream: false,
    ...(reasoning ? { reasoning } : {}),
  };

  await handleChatCore({
    body,
    modelInfo: { provider: "codex", model },
    credentials: { accessToken: "test-token", providerSpecificData: {} },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn() },
    connectionId: "test-connection",
    rtkEnabled: false,
    headroomEnabled: false,
    cavemanEnabled: false,
    ponytailEnabled: false,
    pxpipeEnabled: false,
    sourceFormatOverride: "openai-responses",
    clientRawRequest: {
      endpoint: "/v1/responses",
      body,
      headers: {
        accept: "application/json",
        "user-agent": "codex-cli/0.144.1",
      },
    },
  });

  const forwarded = executeMock.mock.calls.at(-1)[0];
  return new CodexExecutor().transformRequest(forwarded.model, forwarded.body, true, {});
}

describe("Codex native passthrough reasoning summary defaults", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    executeMock.mockResolvedValue({
      response: new Response("", { status: 200 }),
      url: "https://chatgpt.com/backend-api/codex/responses",
      headers: {},
      transformedBody: null,
    });
    forcedSSEToJsonMock.mockResolvedValue({
      success: true,
      response: new Response("{}", { status: 200 }),
    });
  });

  it("defaults summary to auto on passthrough reasoning without summary", async () => {
    const out = await runPassthroughToCodex("gpt-5.3-codex", { effort: "high" });
    expect(out.reasoning).toEqual({ effort: "high", summary: "auto" });
  });

  it("defaults summary to auto on suffix-effort passthrough when reasoning has no summary", async () => {
    const out = await runPassthroughToCodex("gpt-5.3-codex(high)", { effort: "low" });
    expect(out.reasoning).toEqual({ effort: "high", summary: "auto" });
  });

  it("preserves explicit summary on suffix-effort passthrough", async () => {
    const out = await runPassthroughToCodex("gpt-5.3-codex(high)", {
      effort: "low",
      summary: "concise",
    });
    expect(out.reasoning).toEqual({ effort: "high", summary: "concise" });
  });
});
