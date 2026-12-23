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

const SIGNATURE = Buffer.from([0x12, 4, 1, 2, 3, 4]).toString("base64");
const thinking = { type: "thinking", thinking: "Look it up.", signature: SIGNATURE };
const redacted = { type: "redacted_thinking", data: "ZW5jcnlwdGVk" };
const text = { type: "text", text: "Checking." };
const toolUse = { type: "tool_use", id: "toolu_1", name: "lookup", input: { code: "A" } };

const providerEvents = [
  { type: "message_start", message: { id: "msg_1", model: "union-alpha" } },
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "thinking", thinking: "", signature: "" },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "thinking_delta", thinking: thinking.thinking },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "signature_delta", signature: SIGNATURE },
  },
  { type: "content_block_start", index: 1, content_block: redacted },
  { type: "content_block_start", index: 2, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 2, delta: { type: "text_delta", text: text.text } },
  { type: "content_block_start", index: 3, content_block: { ...toolUse, input: {} } },
  {
    type: "content_block_delta",
    index: 3,
    delta: { type: "input_json_delta", partial_json: '{"code":"A"}' },
  },
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 2 } },
  { type: "message_stop" },
];

const question = { role: "user", content: "What is A?" };

async function askUnionAlpha(messages) {
  const body = {
    model: "union-alpha",
    max_tokens: 4096,
    stream: false,
    thinking: { type: "enabled", budget_tokens: 2048 },
    tools: [{ name: "lookup", input_schema: { type: "object", properties: {} } }],
    messages,
  };
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider: "opencode", model: "union-alpha" },
    credentials: { connectionId: "conn-a" },
    clientRawRequest: { endpoint: "/v1/messages", body, headers: {} },
    connectionId: "conn-a",
    sourceFormatOverride: "claude",
  });
  return response.json();
}

beforeEach(() => {
  fetchMock.mockReset();
  fetchMock.mockImplementation(
    async () =>
      new Response(providerEvents.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      }),
  );
});

describe("a tool result sent back with a reply collected from a stream", () => {
  it("carries the thinking and redacted thinking to the provider unchanged", async () => {
    const reply = await askUnionAlpha([question]);
    expect(reply.content).toEqual([thinking, redacted, text, toolUse]);

    await askUnionAlpha([
      question,
      { role: "assistant", content: reply.content },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: toolUse.id, content: "Alpha" }],
      },
    ]);

    const followUp = JSON.parse(fetchMock.mock.calls.at(-1)[1].body);
    const { content } = followUp.messages.find(({ role }) => role === "assistant");
    expect(content.slice(0, 2)).toEqual([thinking, redacted]);
    expect(content.map(({ type }) => type)).toEqual(reply.content.map(({ type }) => type));
  });
});
