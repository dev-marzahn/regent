import { describe, expect, it, vi } from "vite-plus/test";

const { saveRequestDetail } = vi.hoisted(() => ({
  saveRequestDetail: vi.fn(async () => {}),
}));

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail,
  saveRequestUsage: vi.fn(async () => {}),
}));

const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { handleForcedSSEToJson } =
  await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
const { translateNonStreamingResponse } =
  await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");

function context(raw, sourceFormat, targetFormat, extra = {}) {
  return {
    providerResponse: new Response(raw, { headers: { "content-type": "text/event-stream" } }),
    provider: targetFormat === FORMATS.OPENAI_RESPONSES ? "codex" : "op-test-chat",
    model: "test-model",
    sourceFormat,
    targetFormat,
    body: { model: "test-model", stream: false, messages: [] },
    stream: false,
    requestStartTime: Date.now(),
    connectionId: "test-connection",
    clientRawRequest: { endpoint: "/v1/messages" },
    trackDone: vi.fn(),
    appendLog: vi.fn(),
    ...extra,
  };
}

function responsesSSE(output) {
  const event = (type, data) => `event: ${type}\ndata: ${JSON.stringify(data)}\n\n`;
  return (
    event("response.created", { response: { id: "resp_test", created_at: 1700000000 } }) +
    output
      .map((item, output_index) => event("response.output_item.done", { item, output_index }))
      .join("") +
    event("response.completed", {
      response: { usage: { input_tokens: 12, output_tokens: 7, total_tokens: 19 } },
    })
  );
}

const toolItem = {
  type: "function_call",
  call_id: "call_test",
  name: "lookup",
  arguments: '{"code":"A"}',
};

const thinking = { type: "thinking", thinking: "Look it up." };
const answer = { type: "text", text: "Checking." };
const toolUse = { type: "tool_use", id: "toolu_test", name: "lookup", input: { code: "A" } };
const EMPTY = { thinking: { thinking: "" }, text: { text: "" }, tool_use: { input: {} } };

function deltasOf(block) {
  if (block.type === "thinking") {
    return [
      { type: "thinking_delta", thinking: block.thinking },
      { type: "signature_delta", signature: "signed" },
    ];
  }
  if (block.type === "text") return [{ type: "text_delta", text: block.text }];
  return ['{"code":', '"A"}'].map((partial_json) => ({ type: "input_json_delta", partial_json }));
}

describe("handleForcedSSEToJson across client formats", () => {
  it.each(["<decision>allow</decision>", "<decision>block</decision>"])(
    "preserves upstream text verbatim for Claude JSON clients: %s",
    async (text) => {
      const raw = responsesSSE([
        { type: "message", role: "assistant", content: [{ type: "output_text", text }] },
      ]);
      const result = await handleForcedSSEToJson(
        context(raw, FORMATS.CLAUDE, FORMATS.OPENAI_RESPONSES),
      );
      expect(result.success).toBe(true);
      expect(result.response.headers.get("content-type")).toBe("application/json");
      const json = await result.response.json();
      expect(json).toMatchObject({
        type: "message",
        role: "assistant",
        model: "test-model",
        content: [{ type: "text", text }],
        stop_reason: "end_turn",
        stop_sequence: null,
        usage: { input_tokens: 12, output_tokens: 7 },
      });
      expect(json).not.toHaveProperty("choices");
    },
  );

  it("returns Responses function calls as Claude tool_use blocks", async () => {
    const result = await handleForcedSSEToJson(
      context(responsesSSE([toolItem]), FORMATS.CLAUDE, FORMATS.OPENAI_RESPONSES),
    );
    const json = await result.response.json();
    expect(json.content).toEqual([
      { type: "tool_use", id: "call_test", name: "lookup", input: { code: "A" } },
    ]);
    expect(json.stop_reason).toBe("tool_use");
  });

  it("returns standard Chat SSE as a Claude message and preserves truncation", async () => {
    const chunks = [
      {
        id: "chatcmpl_test",
        model: "test-model",
        choices: [{ delta: { content: "partial" }, finish_reason: null }],
      },
      {
        choices: [{ delta: {}, finish_reason: "length" }],
        usage: { prompt_tokens: 8, completion_tokens: 2 },
      },
    ];
    const raw =
      chunks.map((chunk) => `data: ${JSON.stringify(chunk)}\n\n`).join("") + "data: [DONE]\n\n";
    const result = await handleForcedSSEToJson(context(raw, FORMATS.CLAUDE, FORMATS.OPENAI));
    const json = await result.response.json();
    expect(json.content).toEqual([{ type: "text", text: "partial" }]);
    expect(json.stop_reason).toBe("max_tokens");
    expect(json.usage).toEqual({ input_tokens: 8, output_tokens: 2 });
  });

  it.each([
    ["thinking and a tool call", [thinking, toolUse], [thinking, toolUse]],
    ["an answer without its thinking", [thinking, answer, toolUse], [answer, toolUse]],
  ])("returns a stream in Claude's format as a Claude message: %s", async (_, sent, received) => {
    const raw = [
      { type: "message_start", message: { id: "msg_test", model: "test-model" } },
      ...sent.flatMap((block, index) => [
        { type: "content_block_start", index, content_block: { ...block, ...EMPTY[block.type] } },
        ...deltasOf(block).map((delta) => ({ type: "content_block_delta", index, delta })),
        { type: "content_block_stop", index },
      ]),
      {
        type: "message_delta",
        delta: { stop_reason: "tool_use" },
        usage: { input_tokens: 8, output_tokens: 2 },
      },
      { type: "message_stop" },
    ]
      .map((event) => `data: ${JSON.stringify(event)}\n\n`)
      .join("");

    const result = await handleForcedSSEToJson(context(raw, FORMATS.CLAUDE, FORMATS.CLAUDE));

    expect(await result.response.json()).toMatchObject({
      id: "msg_test",
      type: "message",
      content: received,
      stop_reason: "tool_use",
      usage: { input_tokens: 8, output_tokens: 2 },
    });
  });

  it("keeps empty output as empty text rather than inventing content", async () => {
    const result = await handleForcedSSEToJson(
      context(responsesSSE([]), FORMATS.CLAUDE, FORMATS.OPENAI_RESPONSES),
    );
    expect((await result.response.json()).content).toEqual([{ type: "text", text: "" }]);
  });

  it.each([
    [FORMATS.OPENAI, (json) => json.choices[0].message.content],
    [FORMATS.OPENAI_RESPONSES, (json) => json.output[0].content[0].text],
    [FORMATS.GEMINI, (json) => json.response.candidates[0].content.parts[0].text],
  ])("preserves the %s client shape", async (sourceFormat, extractText) => {
    const raw = responsesSSE([
      { type: "message", role: "assistant", content: [{ type: "output_text", text: "hello" }] },
    ]);
    const result = await handleForcedSSEToJson(
      context(raw, sourceFormat, FORMATS.OPENAI_RESPONSES),
    );
    expect(extractText(await result.response.json())).toBe("hello");
  });

  it("returns 502 instead of collapsing a terminal Kiro SSE error into stop", async () => {
    const raw = [
      'data: {"choices":[{"delta":{"content":"partial"},"finish_reason":null}]}',
      'data: {"error":{"message":"Kiro stream ended incompletely","code":"kiro_missing_terminal"}}',
      "data: [DONE]",
      "",
    ].join("\n\n");
    const result = await handleForcedSSEToJson(
      context(raw, FORMATS.OPENAI, FORMATS.OPENAI, {
        provider: "kiro",
        model: "kr/claude-opus-4.8",
        clientRawRequest: { endpoint: "/v1/chat/completions" },
      }),
    );
    const json = await result.response.json();
    expect(result.success).toBe(false);
    expect(result.response.status).toBe(502);
    expect(json.error.message).toContain("Kiro stream ended incompletely");
    expect(json).not.toHaveProperty("choices");
  });

  it("captures the provider SSE response and request alongside the assembled OpenAI message when Kiro SSE succeeds", async () => {
    saveRequestDetail.mockClear();
    const raw = [
      'data: {"choices":[{"delta":{"content":"The gates open."},"finish_reason":null}]}',
      'data: {"choices":[{"delta":{},"finish_reason":"stop"}]}',
      "data: [DONE]",
      "",
    ].join("\n\n");
    const result = await handleForcedSSEToJson(
      context(raw, FORMATS.OPENAI, FORMATS.OPENAI, {
        provider: "kiro",
        model: "kr/claude-opus-4.8",
        body: { messages: [{ role: "user", content: "I approach the gates." }] },
        finalBody: {
          conversationState: {
            currentMessage: { userInputMessage: { content: "I approach the gates." } },
          },
        },
      }),
    );
    expect(result.success).toBe(true);
    expect((await result.response.json()).choices[0].message.content).toBe("The gates open.");
    expect(saveRequestDetail).toHaveBeenCalledWith(
      expect.objectContaining({
        request: expect.objectContaining({
          messages: [{ role: "user", content: "I approach the gates." }],
        }),
        providerRequest: expect.objectContaining({ conversationState: expect.any(Object) }),
        providerResponse: raw,
        response: expect.objectContaining({ content: "The gates open." }),
      }),
    );
  });
});

describe("translateNonStreamingResponse", () => {
  it("converts ordinary non-streaming Chat responses to Claude messages", () => {
    const json = translateNonStreamingResponse(
      {
        id: "chatcmpl_test",
        model: "test-model",
        choices: [{ message: { content: "unchanged" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      },
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
    );
    expect(json.content).toEqual([{ type: "text", text: "unchanged" }]);
    expect(json.stop_reason).toBe("end_turn");
  });
});
