import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
  trackPendingRequest: vi.fn(),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: fetchMock,
  proxyAwareFetch: fetchMock,
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { storeClaudeThinking, restoreClaudeThinking, clearClaudeThinkingStore } =
  await import("../../open-sse/services/claudeThinkingStore.js");
const { FORMATS } = await import("../../open-sse/translator/formats.js");

function caqsSignature(seed) {
  const bytes = (field, payload) => [(field << 3) | 2, payload.length, ...payload];
  const kind = [...Buffer.from("thinking")];
  const channel = [0x08, 16, 0x18, 2, 0x38, 1, ...bytes(8, kind)];
  const container = [...bytes(1, channel), ...bytes(5, Array(32).fill(seed))];
  return Buffer.from([0x08, 4, ...bytes(2, container), 0x18, 1]).toString("base64");
}

const MODEL = "claude-sonnet-4-5";
const CONNECTION = "conn-a";
const SIGNATURE = caqsSignature(1);
const BINDING = { provider: "claude", model: MODEL, connectionId: CONNECTION, apiKeyId: "key-a" };
const CLAUDE_CODE_HEADERS = { "user-agent": "claude-cli/2.1.0 (external, cli)" };

const signedTurn = [
  { type: "thinking", thinking: "", signature: SIGNATURE },
  { type: "tool_use", id: "toolu_1", name: "get_time", input: {} },
];
const signedTurnWithCacheMarker = [
  signedTurn[0],
  { ...signedTurn[1], cache_control: { type: "ephemeral" } },
];

const history = (assistantContent) => [
  { role: "user", content: "what time is it" },
  { role: "assistant", content: assistantContent },
  { role: "user", content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "12:00" }] },
];

const requestBody = (assistantContent) => ({
  model: MODEL,
  max_tokens: 1024,
  stream: false,
  thinking: { type: "enabled", budget_tokens: 2048 },
  messages: history(assistantContent),
});

const rejection = () =>
  new Response(
    JSON.stringify({
      type: "error",
      error: {
        type: "invalid_request_error",
        message: "messages.1.content.0: Invalid `signature` in `thinking` block",
      },
    }),
    { status: 400, headers: { "content-type": "application/json" } },
  );

const completion = () =>
  Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: MODEL,
    content: [{ type: "text", text: "It is noon." }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  });

const callGateway = ({ body, headers = {}, apiKeyId = "key-a" }) =>
  handleChatCore({
    body,
    modelInfo: { provider: "claude", model: MODEL },
    credentials: { apiKey: "sk-ant-api03-fake", connectionId: CONNECTION },
    clientRawRequest: { endpoint: "/v1/messages", body, headers },
    connectionId: CONNECTION,
    apiKey: "sk-client-test",
    apiKeyId,
    sourceFormatOverride: FORMATS.CLAUDE,
  });

const upstreamAssistantContent = (callIndex) =>
  JSON.parse(fetchMock.mock.calls[callIndex][1].body).messages[1].content;
const blockTypes = (content) => content.map((block) => block.type);

describe("signed thinking through the real request and executor path", () => {
  beforeEach(() => {
    clearClaudeThinkingStore();
    fetchMock.mockReset();
  });

  it("sends Claude Code's signed history upstream intact in one request", async () => {
    fetchMock.mockResolvedValueOnce(completion());
    const result = await callGateway({
      body: requestBody(signedTurn),
      headers: CLAUDE_CODE_HEADERS,
    });
    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(upstreamAssistantContent(0)).toEqual(signedTurnWithCacheMarker);
  });

  it("does not strip or resend Claude Code's own thinking when another connection cached the same signature", async () => {
    storeClaudeThinking({ content: signedTurn, ...BINDING, connectionId: "conn-b" });
    fetchMock.mockResolvedValueOnce(rejection());
    const result = await callGateway({
      body: requestBody(signedTurn),
      headers: CLAUDE_CODE_HEADERS,
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe(400);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(upstreamAssistantContent(0)).toEqual(signedTurnWithCacheMarker);
    expect(
      restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING, connectionId: "conn-b" }),
    ).not.toBeNull();
  });

  it("restores stored thinking for a client that cannot replay it", async () => {
    storeClaudeThinking({ content: signedTurn, ...BINDING });
    fetchMock.mockResolvedValueOnce(completion());
    const result = await callGateway({ body: requestBody([signedTurn[1]]) });
    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(blockTypes(upstreamAssistantContent(0))).toEqual(["thinking", "tool_use"]);
    expect(upstreamAssistantContent(0)[0].signature).toBe(SIGNATURE);
  });

  it("does not restore another gateway key's thinking", async () => {
    storeClaudeThinking({ content: signedTurn, ...BINDING });
    fetchMock.mockResolvedValueOnce(completion());
    await callGateway({ body: requestBody([signedTurn[1]]), apiKeyId: "key-b" });
    expect(upstreamAssistantContent(0).map((block) => block.signature)).not.toContain(SIGNATURE);
  });

  it("resends once without the restored thinking when Anthropic rejects it", async () => {
    storeClaudeThinking({ content: signedTurn, ...BINDING });
    fetchMock.mockResolvedValueOnce(rejection()).mockResolvedValueOnce(completion());
    const result = await callGateway({ body: requestBody([signedTurn[1]]) });
    expect(result.success).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(blockTypes(upstreamAssistantContent(0))).toEqual(["thinking", "tool_use"]);
    expect(blockTypes(upstreamAssistantContent(1))).not.toContain("thinking");
    expect(restoreClaudeThinking({ toolUseIds: ["toolu_1"], ...BINDING })).toBeNull();
  });
});
