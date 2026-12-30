import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { saveRequestDetail, saveRequestUsage } = vi.hoisted(() => ({
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: vi.fn(async () => {}),
}));

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail,
  saveRequestUsage,
}));

const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { handleForcedSSEToJson } =
  await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
const { handleNonStreamingResponse } =
  await import("../../open-sse/handlers/chatCore/nonStreamingHandler.js");
const { chatReplyForClient } = await import("../../open-sse/handlers/chatCore/clientReply.js");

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
    credentials: { connectionId: "test-connection" },
    clientRawRequest: { endpoint: "/v1/messages" },
    trackDone: vi.fn(),
    redact: (value) => value,
    appendLog: vi.fn(),
    reqLogger: { logProviderResponse: vi.fn(), logConvertedResponse: vi.fn() },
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

const thinking = { type: "thinking", thinking: "Look it up.", signature: "signed" };
const hiddenThinking = { type: "thinking", thinking: "", signature: "signed too" };
const redacted = { type: "redacted_thinking", data: "ZW5jcnlwdGVk" };
const answer = { type: "text", text: "Checking." };
const toolUse = { type: "tool_use", id: "toolu_test", name: "lookup", input: { code: "A" } };
const secondToolUse = { ...toolUse, id: "toolu_second" };
const EMPTY = {
  thinking: { thinking: "", signature: "" },
  text: { text: "" },
  tool_use: { input: {} },
};

function deltasOf(block) {
  if (block.type === "redacted_thinking") return [];
  if (block.type === "thinking") {
    return [
      { type: "thinking_delta", thinking: block.thinking },
      { type: "signature_delta", signature: block.signature },
    ];
  }
  if (block.type === "text") return [{ type: "text_delta", text: block.text }];
  return ['{"code":', '"A"}'].map((partial_json) => ({ type: "input_json_delta", partial_json }));
}

const eventLines = (events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

const blockEvents = (blocks) => [
  { type: "message_start", message: { id: "msg_test", model: "test-model" } },
  ...blocks.flatMap((block, index) => [
    { type: "content_block_start", index, content_block: { ...block, ...EMPTY[block.type] } },
    ...deltasOf(block).map((delta) => ({ type: "content_block_delta", index, delta })),
    { type: "content_block_stop", index },
  ]),
];

const claudeSSE = (blocks, delta = { stop_reason: "tool_use" }, cacheUsage = {}) =>
  eventLines([
    ...blockEvents(blocks),
    { type: "message_delta", delta, usage: { input_tokens: 8, output_tokens: 2, ...cacheUsage } },
    { type: "message_stop" },
  ]);

const contentBlocks = (text) => (text ? [thinking, { type: "text", text }] : [thinking]);
const sseResponse = (raw) =>
  new Response(raw, { headers: { "content-type": "text/event-stream" } });

const chatStream = (text) => ({
  targetFormat: FORMATS.OPENAI,
  providerResponse: sseResponse(
    eventLines([
      { choices: [{ delta: { reasoning_content: thinking.thinking } }] },
      { choices: [{ delta: { content: text }, finish_reason: "stop" }] },
    ]),
  ),
});
const claudeStream = (text) => ({
  targetFormat: FORMATS.CLAUDE,
  providerResponse: sseResponse(claudeSSE(contentBlocks(text), { stop_reason: "end_turn" })),
});
const chatJson = (text) => ({
  targetFormat: FORMATS.OPENAI,
  providerResponse: Response.json({
    choices: [
      {
        message: { role: "assistant", content: text, reasoning_content: thinking.thinking },
        finish_reason: "stop",
      },
    ],
  }),
});
const claudeJson = (text) => ({
  targetFormat: FORMATS.CLAUDE,
  providerResponse: Response.json({
    type: "message",
    content: contentBlocks(text),
    stop_reason: "end_turn",
  }),
});

const recordedReply = () => saveRequestDetail.mock.lastCall[0].response;
const recordedTokens = () => saveRequestUsage.mock.lastCall[0].tokens;

beforeEach(() => {
  saveRequestDetail.mockClear();
  saveRequestUsage.mockClear();
});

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
    ["thinking and a tool call", [thinking, toolUse]],
    ["an answer with its thinking", [thinking, answer, toolUse]],
    ["redacted thinking in its place", [thinking, redacted, answer, toolUse]],
    ["thinking between tool calls", [thinking, toolUse, hiddenThinking, secondToolUse]],
  ])("returns a stream in Claude's format as a Claude message: %s", async (_, blocks) => {
    const ctx = context(claudeSSE(blocks), FORMATS.CLAUDE, FORMATS.CLAUDE);
    const usage = { input_tokens: 8, output_tokens: 2 };

    const result = await handleForcedSSEToJson(ctx);

    expect(await result.response.json()).toEqual({
      id: "msg_test",
      type: "message",
      role: "assistant",
      model: "test-model",
      content: blocks,
      stop_reason: "tool_use",
      stop_sequence: null,
      usage,
    });
    expect(ctx.appendLog).toHaveBeenCalledWith({
      tokens: expect.objectContaining({ prompt_tokens: 8, completion_tokens: 2 }),
      status: "200 OK",
    });
    expect(saveRequestDetail).toHaveBeenCalledWith(
      expect.objectContaining({
        response: expect.objectContaining({
          thinking: thinking.thinking,
          finish_reason: "tool_calls",
        }),
      }),
    );
  });

  it("gives a Claude client its own tool names back beside the thinking", async () => {
    const sent = { ...toolUse, name: "run_command" };
    const result = await handleForcedSSEToJson(
      context(claudeSSE([thinking, sent]), FORMATS.CLAUDE, FORMATS.CLAUDE, {
        toolNameMap: new Map([["run_command", "terminal"]]),
      }),
    );
    expect((await result.response.json()).content).toEqual([
      thinking,
      { ...toolUse, name: "terminal" },
    ]);
  });

  it("tells a Claude client why the model refused", async () => {
    const refusal = { stop_reason: "refusal", stop_details: { explanation: "Not allowed." } };
    const result = await handleForcedSSEToJson(
      context(claudeSSE([thinking], refusal), FORMATS.CLAUDE, FORMATS.CLAUDE),
    );
    expect(await result.response.json()).toMatchObject({
      content: [thinking, { type: "text", text: "Not allowed." }],
      stop_reason: "refusal",
    });
  });

  it.each([
    ["a provider that only streams", handleForcedSSEToJson],
    ["a provider that streams unasked", handleNonStreamingResponse],
  ])("returns an error in a Claude stream after thinking as an error: %s", async (_, handle) => {
    const failure = {
      type: "error",
      error: { type: "overloaded_error", message: "Overloaded" },
    };
    const result = await handle(
      context(eventLines([...blockEvents([thinking]), failure]), FORMATS.CLAUDE, FORMATS.CLAUDE),
    );
    expect(result.success).toBe(false);
    expect(result.response.status).toBe(502);
    expect((await result.response.json()).error.message).toContain("Overloaded");
  });

  it("keeps the thinking when a provider streams in Claude's format unasked", async () => {
    const blocks = [thinking, redacted, answer, toolUse];
    const result = await handleNonStreamingResponse(
      context(claudeSSE(blocks), FORMATS.CLAUDE, FORMATS.CLAUDE),
    );
    expect(await result.response.json()).toMatchObject({
      type: "message",
      content: blocks,
      stop_reason: "tool_use",
      usage: { input_tokens: 8, output_tokens: 2 },
    });
    expect(recordedReply()).toEqual({
      content: answer.text,
      thinking: thinking.thinking,
      finish_reason: "tool_calls",
    });
    expect(recordedTokens()).toMatchObject({ prompt_tokens: 8, completion_tokens: 2 });
  });

  it.each(
    [
      ["a provider that only streams", handleForcedSSEToJson],
      ["a provider that streams unasked", handleNonStreamingResponse],
    ].flatMap(([kind, handle]) =>
      [FORMATS.CLAUDE, FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES].map((client) => [
        client,
        kind,
        handle,
      ]),
    ),
  )("records the one-hour cache writes for a %s client of %s", async (client, _, handle) => {
    const raw = claudeSSE([answer], undefined, {
      cache_creation_input_tokens: 70,
      cache_creation: { ephemeral_5m_input_tokens: 20, ephemeral_1h_input_tokens: 50 },
    });
    await handle(context(raw, client, FORMATS.CLAUDE));
    expect(recordedTokens()).toMatchObject({
      prompt_tokens: 78,
      cache_creation_input_tokens: 70,
      cache_creation_1h_input_tokens: 50,
    });
  });

  it.each([
    ["a provider that only streams", handleForcedSSEToJson],
    ["a provider that streams unasked", handleNonStreamingResponse],
  ])("gives a Claude client the last reported server tool use: %s", async (_, handle) => {
    const reported = (usage) => ({ type: "message_delta", delta: {}, usage });
    const raw = eventLines([
      ...blockEvents([answer]),
      reported({ output_tokens: 1, server_tool_use: { web_search_requests: 1 } }),
      reported({
        output_tokens: 1,
        server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 },
      }),
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { input_tokens: 8, output_tokens: 2 },
      },
      { type: "message_stop" },
    ]);
    const result = await handle(context(raw, FORMATS.CLAUDE, FORMATS.CLAUDE));
    expect((await result.response.json()).usage).toEqual({
      input_tokens: 8,
      output_tokens: 2,
      server_tool_use: { web_search_requests: 2, web_fetch_requests: 1 },
    });
  });

  it.each([
    ["a provider that only streams", handleForcedSSEToJson],
    ["a provider that streams unasked", handleNonStreamingResponse],
  ])("reads OpenAI chat chunks from a provider set to Claude's format: %s", async (_, handle) => {
    const raw = eventLines([
      { choices: [{ delta: { reasoning_content: thinking.thinking } }] },
      {
        choices: [{ delta: { content: answer.text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 4 },
      },
    ]);
    const result = await handle(context(raw, FORMATS.CLAUDE, FORMATS.CLAUDE));
    expect(await result.response.json()).toMatchObject({
      type: "message",
      content: [{ type: "thinking", thinking: thinking.thinking }, answer],
      stop_reason: "end_turn",
      usage: { input_tokens: 3, output_tokens: 4 },
    });
    expect(recordedReply()).toEqual({
      content: answer.text,
      thinking: thinking.thinking,
      finish_reason: "stop",
    });
    expect(recordedTokens()).toMatchObject({ prompt_tokens: 3, completion_tokens: 4 });
  });

  it.each([
    ["a provider that only streams", handleForcedSSEToJson],
    ["a provider that streams unasked", handleNonStreamingResponse],
  ])("keeps a Claude reply that ends with a chat usage frame: %s", async (_, handle) => {
    const usageFrame = { choices: [], usage: { prompt_tokens: 8, completion_tokens: 2 } };
    const raw = claudeSSE([thinking, answer]) + eventLines([usageFrame]);
    const result = await handle(context(raw, FORMATS.CLAUDE, FORMATS.CLAUDE));
    expect(await result.response.json()).toMatchObject({
      type: "message",
      content: [thinking, answer],
      usage: { input_tokens: 8, output_tokens: 2 },
    });
  });

  it("records the cost a provider set to Claude's format reports in chat chunks", async () => {
    const raw = eventLines([
      {
        choices: [{ delta: { content: answer.text }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 4, cost: 0.25 },
      },
    ]);
    await handleNonStreamingResponse(context(raw, FORMATS.CLAUDE, FORMATS.CLAUDE));
    expect(recordedTokens()).toMatchObject({ cost_usd: 0.25 });
  });

  it.each([
    ["signed", { reasoning_signature: "signed" }, thinking],
    ["unsigned", {}, { type: "thinking", thinking: thinking.thinking }],
  ])(
    "keeps %s thinking beside an answer streamed as OpenAI chat for a Claude client",
    async (_, signature, block) => {
      const raw = eventLines([
        { choices: [{ delta: { reasoning_content: thinking.thinking, ...signature } }] },
        { choices: [{ delta: { content: answer.text }, finish_reason: "stop" }] },
      ]);
      const result = await handleForcedSSEToJson(context(raw, FORMATS.CLAUDE, FORMATS.OPENAI));
      expect((await result.response.json()).content).toEqual([block, answer]);
    },
  );

  describe.each([
    ["chat chunks from a provider that always streams", handleForcedSSEToJson, chatStream],
    ["a Claude stream from a provider that always streams", handleForcedSSEToJson, claudeStream],
    ["chat chunks sent unasked", handleNonStreamingResponse, chatStream],
    ["a Claude stream sent unasked", handleNonStreamingResponse, claudeStream],
    ["a chat reply in JSON", handleNonStreamingResponse, chatJson],
    ["a Claude reply in JSON", handleNonStreamingResponse, claudeJson],
  ])("thinking in a whole reply read from %s", (_, handle, providerSends) => {
    const replyTo = async (sourceFormat, endpoint, text) => {
      const { providerResponse, targetFormat } = providerSends(text);
      const result = await handle(
        context("", sourceFormat, targetFormat, {
          providerResponse,
          clientRawRequest: { endpoint },
        }),
      );
      return result.response.json();
    };

    it("reaches a Responses client as a reasoning item beside the answer", async () => {
      const reply = await replyTo(FORMATS.OPENAI_RESPONSES, "/v1/responses", answer.text);
      expect(reply.output).toEqual([
        { type: "reasoning", summary: [{ type: "summary_text", text: thinking.thinking }] },
        {
          type: "message",
          role: "assistant",
          content: [{ type: "output_text", text: answer.text, annotations: [] }],
        },
      ]);
    });

    it.each(["/v1/chat/completions", "/v1/api/chat"])(
      "reaches a client of %s only when there is no answer",
      async (endpoint) => {
        const answered = await replyTo(FORMATS.OPENAI, endpoint, answer.text);
        expect(answered.choices[0].message).toEqual({ role: "assistant", content: answer.text });
        const unanswered = await replyTo(FORMATS.OPENAI, endpoint, "");
        expect(unanswered.choices[0].message).toEqual({
          role: "assistant",
          content: "",
          reasoning_content: thinking.thinking,
        });
      },
    );
  });

  it("gives a chat client the answer and tool call of a Claude stream without its thinking", async () => {
    const raw = claudeSSE([thinking, redacted, answer, toolUse]);
    const chat = await handleForcedSSEToJson(context(raw, FORMATS.OPENAI, FORMATS.CLAUDE));
    expect((await chat.response.json()).choices[0].message).toEqual({
      role: "assistant",
      content: answer.text,
      tool_calls: [
        {
          id: toolUse.id,
          type: "function",
          function: { name: "lookup", arguments: '{"code":"A"}' },
        },
      ],
    });
  });

  it("gives a Responses client the thinking, answer and tool call of a Claude stream in order", async () => {
    const raw = claudeSSE([thinking, redacted, answer, toolUse]);
    const result = await handleForcedSSEToJson(
      context(raw, FORMATS.OPENAI_RESPONSES, FORMATS.CLAUDE),
    );
    expect((await result.response.json()).output.map(({ type }) => type)).toEqual([
      "reasoning",
      "message",
      "function_call",
    ]);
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

describe("chatReplyForClient", () => {
  it("converts ordinary non-streaming Chat responses to Claude messages", () => {
    const json = chatReplyForClient(
      {
        id: "chatcmpl_test",
        model: "test-model",
        choices: [{ message: { content: "unchanged" }, finish_reason: "stop" }],
        usage: { prompt_tokens: 3, completion_tokens: 1 },
      },
      { sourceFormat: FORMATS.CLAUDE },
    );
    expect(json.content).toEqual([{ type: "text", text: "unchanged" }]);
    expect(json.stop_reason).toBe("end_turn");
  });
});
