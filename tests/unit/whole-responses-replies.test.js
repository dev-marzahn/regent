import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
const saveRequestUsage = vi.fn(async () => {});
vi.mock("@/lib/usageDb.js", async () => ({
  ...(await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
  saveRequestUsage: (...args) => saveRequestUsage(...args),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { geminiChatReply, transformOpenAISSEToGeminiSSE } =
  await import("../../open-sse/translator/concerns/geminiReply.js");

const TEXT = "The gates open.";
const LATER_TEXT = " Gate 2 is next.";
const THOUGHTS = ["Count the gates.", "Check the locks."];
const CLIENT_TOOL = "open_gate_".padEnd(140, "n");
const ARGS = { gate: 2 };
const USAGE = {
  input_tokens: 100,
  input_tokens_details: { cached_tokens: 40 },
  output_tokens: 12,
  output_tokens_details: { reasoning_tokens: 5 },
  total_tokens: 112,
};
const ENDINGS = {
  finished: { status: "completed" },
  "the token limit": {
    status: "incomplete",
    incomplete_details: { reason: "max_output_tokens" },
  },
  "a content filter": { status: "incomplete", incomplete_details: { reason: "content_filter" } },
};

function replyItems(toolName) {
  return [
    {
      type: "reasoning",
      id: "rs_1",
      summary: THOUGHTS.map((text) => ({ type: "summary_text", text })),
    },
    {
      type: "message",
      id: "msg_1",
      role: "assistant",
      content: [{ type: "output_text", text: TEXT }],
    },
    {
      type: "function_call",
      id: "fc_1",
      call_id: "call_1",
      name: toolName,
      arguments: JSON.stringify(ARGS),
    },
  ];
}

const textAroundTheCall = (toolName) => [
  ...replyItems(toolName),
  {
    type: "message",
    id: "msg_2",
    role: "assistant",
    content: [{ type: "output_text", text: LATER_TEXT }],
  },
];

function deltasOf(item) {
  if (item.type === "reasoning") {
    return item.summary.map(({ text }, summary_index) => ({
      type: "response.reasoning_summary_text.delta",
      item_id: item.id,
      summary_index,
      delta: text,
    }));
  }
  if (item.type === "message") {
    return item.content.map(({ text }) => ({
      type: "response.output_text.delta",
      item_id: item.id,
      delta: text,
    }));
  }
  return [
    {
      type: "response.function_call_arguments.delta",
      item_id: item.id,
      delta: item.arguments,
    },
  ];
}

const eventStream = (events) =>
  new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

function streamedReply(output, ending) {
  const response = { id: "resp_1", created_at: 1700000000 };
  return eventStream([
    { type: "response.created", response },
    ...output.flatMap((item, output_index) => [
      { type: "response.output_item.added", output_index, item },
      ...deltasOf(item),
      { type: "response.output_item.done", output_index, item },
    ]),
    { type: `response.${ending.status}`, response: { ...response, ...ending, usage: USAGE } },
  ]);
}

const jsonReply = (output, ending) =>
  Response.json({ id: "resp_1", object: "response", ...ending, output, usage: USAGE });

const PERPLEXITY = { provider: "perplexity-agent", model: "openai/gpt-5.5" };
const STREAMED_BY_CODEX = {
  upstream: { provider: "codex", model: "gpt-5.5" },
  replyWith: streamedReply,
};
const STREAMED_UNASKED = { upstream: PERPLEXITY, replyWith: streamedReply };
const ANSWERED_WITH_JSON = { upstream: PERPLEXITY, replyWith: jsonReply };
const PROVIDERS = [
  ["always streams", STREAMED_BY_CODEX],
  ["streams unasked", STREAMED_UNASKED],
  ["answers with JSON", ANSWERED_WITH_JSON],
];

const PARAMETERS = { type: "object", properties: { gate: { type: "number" } } };
const CHAT_REQUEST = {
  messages: [{ role: "user", content: "Open gate 2" }],
  tools: [{ type: "function", function: { name: CLIENT_TOOL, parameters: PARAMETERS } }],
};
const GEMINI_REQUEST = {
  contents: [{ role: "user", parts: [{ text: "Open gate 2" }] }],
  tools: [{ functionDeclarations: [{ name: CLIENT_TOOL, parameters: PARAMETERS }] }],
};
const ONLY_JSON = { accept: "application/json" };

const GEMINI_ENDPOINT = {
  endpoint: "/v1beta/models/m:generateContent",
  request: { ...CHAT_REQUEST, stream: false },
  read: async (response) => geminiChatReply(await response.json(), "m"),
};
const GEMINI_ENDPOINT_STREAMING = {
  endpoint: "/v1beta/models/m:streamGenerateContent",
  request: { ...CHAT_REQUEST, stream: true },
};
const ANTIGRAVITY = {
  endpoint: "/v1/chat/completions",
  headers: ONLY_JSON,
  request: { userAgent: "antigravity", request: GEMINI_REQUEST },
  read: async (response) => (await response.json()).response,
};
const GEMINI_BODY = {
  endpoint: "/v1/chat/completions",
  headers: ONLY_JSON,
  request: GEMINI_REQUEST,
};
const CHAT = { endpoint: "/v1/chat/completions", request: { ...CHAT_REQUEST, stream: false } };
const OLLAMA = { ...CHAT, endpoint: "/v1/api/chat" };

async function send(
  { endpoint, headers = {}, request },
  { upstream: { provider, model }, replyWith },
  { ending = ENDINGS.finished, outputFor = replyItems } = {},
) {
  providerFetch.mockImplementationOnce(async (_, { body }) => {
    const [tool] = JSON.parse(body).tools;
    return replyWith(outputFor(tool.name), ending);
  });
  const body = { ...structuredClone(request), model };
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-invented" },
    clientRawRequest: { endpoint, body, headers },
    connectionId: "test-connection",
  });
  return response;
}

beforeEach(() => {
  providerFetch.mockReset();
  saveRequestUsage.mockClear();
});

describe.each(PROVIDERS)("a whole reply from a Responses provider that %s", (_, provider) => {
  it.each([
    ["the Gemini endpoint", GEMINI_ENDPOINT, { id: "call_1" }],
    ["an Antigravity client", ANTIGRAVITY, {}],
  ])("reaches %s complete", async (_client, client, callId) => {
    const reply = await client.read(await send(client, provider));

    expect(reply.candidates[0].content.parts).toEqual([
      { text: THOUGHTS.join("\n\n"), thought: true },
      { text: TEXT },
      { functionCall: { ...callId, name: CLIENT_TOOL, args: ARGS } },
    ]);
    expect(reply.candidates[0].finishReason).toBe("STOP");
    expect(reply.usageMetadata).toEqual({
      promptTokenCount: 100,
      candidatesTokenCount: 7,
      thoughtsTokenCount: 5,
      cachedContentTokenCount: 40,
      totalTokenCount: 112,
    });
    expect(saveRequestUsage).toHaveBeenCalledTimes(1);
    expect(saveRequestUsage.mock.calls[0][0].tokens).toMatchObject({
      prompt_tokens: 100,
      completion_tokens: 12,
      cached_tokens: 40,
      reasoning_tokens: 5,
    });
  });

  describe.each([
    ["the Gemini endpoint", GEMINI_ENDPOINT],
    ["an Antigravity client", ANTIGRAVITY],
  ])("to %s", (_client, client) => {
    it.each([
      ["the token limit", "MAX_TOKENS"],
      ["a content filter", "SAFETY"],
    ])("says when %s ended it", async (ending, finishReason) => {
      const reply = await client.read(await send(client, provider, { ending: ENDINGS[ending] }));

      expect(reply.candidates[0].finishReason).toBe(finishReason);
    });
  });

  it.each([
    ["a chat client", CHAT],
    ["an Ollama client", OLLAMA],
  ])("leaves the reasoning out for %s, a call without text included", async (_client, client) => {
    const outputFor = (toolName) => replyItems(toolName).filter(({ type }) => type !== "message");
    const reply = await (await send(client, provider, { outputFor })).json();

    expect(reply.choices[0].message).toEqual({
      role: "assistant",
      content: null,
      tool_calls: [expect.objectContaining({ id: "call_1" })],
    });
  });

  it.each([
    ["the Gemini endpoint", GEMINI_ENDPOINT],
    ["an Antigravity client", ANTIGRAVITY],
  ])("brings %s the text before and after a tool call", async (_client, client) => {
    const reply = await client.read(await send(client, provider, { outputFor: textAroundTheCall }));

    const texts = reply.candidates[0].content.parts.filter(({ text, thought }) => text && !thought);
    expect(texts.map(({ text }) => text).join("")).toBe(TEXT + LATER_TEXT);
  });

  it.each([
    ["a chat client", CHAT],
    ["an Ollama client", OLLAMA],
  ])("brings %s only the text after a tool call", async (_client, client) => {
    const reply = await (await send(client, provider, { outputFor: textAroundTheCall })).json();

    expect(reply.choices[0].message.content).toBe(LATER_TEXT);
  });
});

it.each([
  ["streams unasked", STREAMED_UNASKED],
  ["answers with JSON", ANSWERED_WITH_JSON],
])(
  "a Gemini body on the chat endpoint gets a chat completion when the provider %s",
  async (_, provider) => {
    const response = await send(GEMINI_BODY, provider, { outputFor: textAroundTheCall });
    const reply = await response.json();

    expect(reply.object).toBe("chat.completion");
    expect(reply.choices[0]).toMatchObject({
      finish_reason: "tool_calls",
      message: {
        content: TEXT + LATER_TEXT,
        tool_calls: [{ function: { name: CLIENT_TOOL, arguments: JSON.stringify(ARGS) } }],
      },
    });
  },
);

it("the Gemini endpoint gives the same reasoning whole as streamed", async () => {
  const whole = await GEMINI_ENDPOINT.read(await send(GEMINI_ENDPOINT, STREAMED_BY_CODEX));
  const response = await send(GEMINI_ENDPOINT_STREAMING, STREAMED_BY_CODEX);
  const events = (await transformOpenAISSEToGeminiSSE(response, "m").text()).matchAll(
    /^data: (.+)$/gm,
  );
  const thoughtsOf = ({ candidates }) =>
    candidates[0].content.parts.filter(({ thought }) => thought).map(({ text }) => text);

  expect(thoughtsOf(whole).join("")).toBe(
    [...events].flatMap(([, event]) => thoughtsOf(JSON.parse(event))).join(""),
  );
});

it.each([
  ["always streams", STREAMED_BY_CODEX],
  ["streams only when asked", STREAMED_UNASKED],
])(
  "an Antigravity client that takes any reply gets a stream when the provider %s",
  async (_, provider) => {
    const response = await send({ ...ANTIGRAVITY, headers: {} }, provider);

    expect(response.headers.get("content-type")).toContain("text/event-stream");
    expect(await response.text()).toContain(TEXT);
  },
);
