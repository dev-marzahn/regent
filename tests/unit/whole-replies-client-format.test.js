import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
const saveRequestDetail = vi.fn(async () => {});
vi.mock("@/lib/usageDb.js", async () => ({
  ...(await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
  saveRequestDetail: (...args) => saveRequestDetail(...args),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const TEXT = "The gates open.";
const THINKING = "Count the gates.";
const PROGRAM = "return await tools.shell({ command: 'pwd' });";

const RESPONSES = {
  sourceFormatOverride: "openai-responses",
  endpoint: "/v1/responses",
  request: {
    input: "Run pwd",
    tools: [
      { type: "custom", name: "exec", description: "Run a program" },
      { type: "function", name: "search", parameters: { type: "object", properties: {} } },
    ],
  },
};
const CLAUDE = {
  sourceFormatOverride: "claude",
  endpoint: "/v1/messages",
  request: {
    max_tokens: 100,
    messages: [{ role: "user", content: "Run pwd" }],
    tools: ["exec", "search"].map((name) => ({ name, input_schema: { type: "object" } })),
  },
};
const CHAT = {
  sourceFormatOverride: "openai",
  endpoint: "/v1/chat/completions",
  request: { messages: [{ role: "user", content: "Run pwd" }] },
};

const CALLS = [
  { name: "exec", args: { input: PROGRAM } },
  { name: "search", args: { query: "gates" } },
];

function geminiBody({
  calls = [],
  cutOff = false,
  finishReason = cutOff ? "MAX_TOKENS" : "STOP",
} = {}) {
  return {
    responseId: "reply-1",
    modelVersion: "gemini-2.5-flash",
    candidates: [
      {
        content: {
          role: "model",
          parts: [
            { text: THINKING, thought: true },
            { text: TEXT },
            ...calls.map((functionCall) => ({ functionCall })),
          ],
        },
        finishReason,
      },
    ],
    usageMetadata: {
      promptTokenCount: 100,
      cachedContentTokenCount: 40,
      candidatesTokenCount: 7,
      thoughtsTokenCount: 5,
      totalTokenCount: 112,
    },
  };
}

const eventStream = (events) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

function geminiEvents(options) {
  const { candidates, usageMetadata, ...reply } = geminiBody(options);
  const [{ content, finishReason }] = candidates;
  const events = content.parts.map((part) => ({
    ...reply,
    candidates: [{ content: { role: "model", parts: [part] } }],
  }));
  return [...events, { ...reply, candidates: [{ finishReason }] }, { ...reply, usageMetadata }];
}

const geminiStream = (options) => eventStream(geminiEvents(options));
const wrappedGeminiStream = (options) =>
  eventStream(geminiEvents(options).map((response) => ({ response })));

function ollamaBody({ calls = [], cutOff = false } = {}) {
  return {
    model: "gpt-oss:20b",
    message: {
      role: "assistant",
      content: TEXT,
      thinking: THINKING,
      tool_calls: calls.map(({ name, args }) => ({ function: { name, arguments: args } })),
    },
    done: true,
    done_reason: cutOff ? "length" : "stop",
    prompt_eval_count: 100,
    prompt_eval_cached_count: 40,
    eval_count: 12,
  };
}

const GEMINI_PROVIDER = { provider: "gemini", model: "gemini-2.5-flash" };
const OLLAMA_PROVIDER = { provider: "ollama", model: "gpt-oss:20b" };
const CLAUDE_PROVIDER = { provider: "anthropic", model: "claude-opus-5-5" };
const GEMINI_CLI_PROVIDER = { provider: "gemini-cli", model: "gemini-3.1-pro-preview" };
const ANTIGRAVITY_PROVIDER = { provider: "antigravity", model: "gemini-4-carbon-low" };
const VERTEX_PROVIDER = { provider: "vertex", model: "gemini-2.5-flash" };
const ALWAYS_STREAMING_PROVIDER = { provider: "api-airforce", model: "m" };
const RESPONSES_PROVIDER = { provider: "openai-compatible-responses-invented", model: "m" };

const GEMINI_REASONING_USAGE = { output_tokens_details: { reasoning_tokens: 5 } };

async function send(client, upstream, reply, { stream }) {
  providerFetch.mockImplementation(async () =>
    reply instanceof Response ? reply.clone() : Response.json(reply),
  );
  const { provider, model, apiKey = "sk-invented" } = upstream;
  const body = { ...structuredClone(client.request), model, stream };
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey, projectId: "invented-project" },
    sourceFormatOverride: client.sourceFormatOverride,
    clientRawRequest: { endpoint: client.endpoint, body, headers: {} },
    connectionId: "test-connection",
  });
  return response;
}

async function ask(client, upstream, reply) {
  return (await send(client, upstream, reply, { stream: false })).json();
}

async function askForStream(client, upstream, reply) {
  const text = await (await send(client, upstream, reply, { stream: true })).text();
  return [...text.matchAll(/^data: (\{.+)$/gm)].map(([, data]) => JSON.parse(data));
}

const recordedReply = () => saveRequestDetail.mock.calls.at(-1)[0].response;

beforeEach(() => {
  providerFetch.mockReset();
  saveRequestDetail.mockClear();
});

describe.each([
  ["in Gemini's format", GEMINI_PROVIDER, geminiBody, GEMINI_REASONING_USAGE],
  [
    "in Gemini CLI's wrapped format",
    GEMINI_CLI_PROVIDER,
    (options) => ({ response: geminiBody(options) }),
    GEMINI_REASONING_USAGE,
  ],
  ["in Ollama's format", OLLAMA_PROVIDER, ollamaBody, {}],
  ["Gemini streamed unasked", GEMINI_PROVIDER, geminiStream, GEMINI_REASONING_USAGE],
  ["Gemini CLI streamed unasked", GEMINI_CLI_PROVIDER, wrappedGeminiStream, GEMINI_REASONING_USAGE],
  [
    "Antigravity streamed unasked",
    ANTIGRAVITY_PROVIDER,
    wrappedGeminiStream,
    GEMINI_REASONING_USAGE,
  ],
  ["Vertex streamed unasked", VERTEX_PROVIDER, geminiStream, GEMINI_REASONING_USAGE],
])("a whole reply %s", (_, upstream, bodyWith, reasoningUsage) => {
  it("reaches a Responses client as a response, with each tool call in its own kind", async () => {
    const reply = await ask(RESPONSES, upstream, bodyWith({ calls: CALLS }));

    expect(reply).toMatchObject({ object: "response", status: "completed" });
    expect(reply).not.toHaveProperty("choices");
    expect(reply.output).toEqual([
      { type: "reasoning", summary: [{ type: "summary_text", text: THINKING }] },
      expect.objectContaining({
        type: "message",
        content: [{ type: "output_text", text: TEXT, annotations: [] }],
      }),
      expect.objectContaining({ type: "custom_tool_call", name: "exec", input: PROGRAM }),
      expect.objectContaining({
        type: "function_call",
        name: "search",
        arguments: '{"query":"gates"}',
      }),
    ]);
    expect(reply.usage).toEqual({
      input_tokens: 100,
      output_tokens: 12,
      total_tokens: 112,
      input_tokens_details: { cached_tokens: 40 },
      ...reasoningUsage,
    });
  });

  it("reaches a Claude client as a message, with its tool calls, thinking and usage", async () => {
    const reply = await ask(CLAUDE, upstream, bodyWith({ calls: CALLS }));

    expect(reply).toMatchObject({ type: "message", role: "assistant", stop_reason: "tool_use" });
    expect(reply).not.toHaveProperty("choices");
    expect(reply.content).toEqual([
      { type: "thinking", thinking: THINKING },
      { type: "text", text: TEXT },
      expect.objectContaining({ type: "tool_use", name: "exec", input: { input: PROGRAM } }),
      expect.objectContaining({ type: "tool_use", name: "search", input: { query: "gates" } }),
    ]);
    expect(reply.usage).toEqual({
      input_tokens: 60,
      output_tokens: 12,
      cache_read_input_tokens: 40,
    });
  });

  it.each([
    ["text", []],
    ["a tool call", CALLS],
  ])("says that %s was cut off in the client's own words", async (_, calls) => {
    const cutOff = bodyWith({ calls, cutOff: true });

    expect(await ask(RESPONSES, upstream, cutOff)).toMatchObject({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
    });
    expect(await ask(CLAUDE, upstream, cutOff)).toMatchObject({ stop_reason: "max_tokens" });
  });

  it.each([
    ["Responses", RESPONSES],
    ["Claude", CLAUDE],
  ])("is recorded with its text and thinking for a %s client", async (_, client) => {
    await ask(client, upstream, bodyWith());

    expect(recordedReply()).toEqual({ content: TEXT, thinking: THINKING, finish_reason: "stop" });
  });
});

it.each([
  [
    "Gemini's",
    GEMINI_PROVIDER,
    geminiBody({ cutOff: true }),
    "max_tokens",
    {
      prompt_tokens: 105,
      completion_tokens: 7,
      total_tokens: 112,
      completion_tokens_details: { reasoning_tokens: 5 },
    },
  ],
  [
    "Ollama's",
    OLLAMA_PROVIDER,
    ollamaBody({ cutOff: true }),
    "length",
    {
      prompt_tokens: 100,
      completion_tokens: 12,
      total_tokens: 112,
      prompt_tokens_details: { cached_tokens: 40 },
    },
  ],
])(
  "a chat client keeps getting %s whole replies as before",
  async (_, upstream, body, finishReason, usage) => {
    const reply = await ask(CHAT, upstream, body);

    expect(reply).toMatchObject({
      object: "chat.completion",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: TEXT },
          finish_reason: finishReason,
        },
      ],
    });
    expect(reply.usage).toEqual(usage);
  },
);

it.each([
  ["whole", geminiBody({ finishReason: "SAFETY" })],
  ["streamed unasked", geminiStream({ finishReason: "SAFETY" })],
  [
    "streamed unasked, its prompt blocked",
    eventStream([{ promptFeedback: { blockReason: "PROHIBITED_CONTENT" } }]),
  ],
])(
  "a Gemini reply stopped for safety says so in the client's own words: %s",
  async (_, stopped) => {
    expect(await ask(RESPONSES, GEMINI_PROVIDER, stopped)).toMatchObject({
      status: "incomplete",
      incomplete_details: { reason: "content_filter" },
    });
    expect(await ask(CLAUDE, GEMINI_PROVIDER, stopped)).toMatchObject({ stop_reason: "refusal" });
  },
);

it("a chat client gets the text, tool calls and usage of a Gemini reply streamed unasked", async () => {
  const reply = await ask(CHAT, GEMINI_PROVIDER, geminiStream({ calls: CALLS }));

  expect(reply).toMatchObject({
    object: "chat.completion",
    choices: [
      {
        message: {
          content: TEXT,
          tool_calls: CALLS.map(({ name, args }) => ({
            type: "function",
            function: { name, arguments: JSON.stringify(args) },
          })),
        },
        finish_reason: "tool_calls",
      },
    ],
    usage: { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112 },
  });
});

it("a chat client gets the thinking of a Gemini reply streamed unasked when it is all there is", async () => {
  const [thinkingOnly] = geminiEvents();
  const { choices } = await ask(CHAT, GEMINI_PROVIDER, eventStream([thinkingOnly]));

  expect(choices[0].message.reasoning_content).toBe(THINKING);
});

const withPart = (part) => ({ candidates: [{ content: { parts: [part] } }] });
const IMAGE = { inlineData: { mimeType: "image/png", data: "aW1n" } };
const IMAGE_URL = "data:image/png;base64,aW1n";
const SIGNED_IMAGE = { ...IMAGE, thoughtSignature: "image-signature" };

it.each([
  ["an image", IMAGE],
  ["a signed image", SIGNED_IMAGE],
])(
  "%s in a Gemini reply streamed unasked reaches the client, and an odd event is skipped",
  async (_, image) => {
    const stream = eventStream([withPart(null), null, withPart({ text: TEXT }), withPart(image)]);

    expect((await ask(CHAT, GEMINI_PROVIDER, stream)).choices[0].message.content).toBe(
      `${TEXT}\n![image](${IMAGE_URL})\n`,
    );
  },
);

it("a signed image in a live Gemini stream reaches a chat client", async () => {
  const chunks = await askForStream(
    CHAT,
    GEMINI_PROVIDER,
    eventStream([withPart(SIGNED_IMAGE), { candidates: [{ finishReason: "STOP" }] }]),
  );

  expect(chunks.flatMap(({ choices }) => choices?.[0]?.delta.images ?? [])).toEqual([
    { type: "image_url", image_url: { url: IMAGE_URL } },
  ]);
});

it("a signature on an image goes back with the tool call after it, for the model that was asked", async () => {
  const upstream = { provider: "antigravity", model: "claude-opus-4-6-thinking" };
  const functionCall = { id: "call-after-image", name: "search", args: {} };
  const reply = await ask(
    CHAT,
    upstream,
    eventStream([withPart(SIGNED_IMAGE), withPart({ functionCall })]),
  );
  expect(reply.model).toBe(upstream.model);

  const [{ message }] = reply.choices;
  const toolResult = { role: "tool", tool_call_id: functionCall.id, content: "Open" };
  const messages = [...CHAT.request.messages, message, toolResult];
  await ask({ ...CHAT, request: { messages } }, upstream, geminiStream());

  const { request } = JSON.parse(providerFetch.mock.lastCall[1].body);
  const sentCall = request.contents.flatMap(({ parts }) => parts).find((part) => part.functionCall);
  expect(sentCall.thoughtSignature).toBe(SIGNED_IMAGE.thoughtSignature);
});

it.each([
  ["length", { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } }],
  ["content_filter", { status: "incomplete", incomplete_details: { reason: "content_filter" } }],
  ["stop", { status: "completed" }],
])(
  "a Responses client learns how a reply collected from an always-streaming provider ended: %s",
  async (finishReason, ending) => {
    const chunk = { choices: [{ delta: { content: TEXT }, finish_reason: finishReason }] };
    const reply = await ask(RESPONSES, ALWAYS_STREAMING_PROVIDER, eventStream([chunk]));

    expect(reply).toMatchObject({ output: [{ content: [{ text: TEXT }] }], ...ending });
    expect("incomplete_details" in reply).toBe("incomplete_details" in ending);
  },
);

it.each([
  ["cut off", true, "response.incomplete", { reason: "max_output_tokens" }],
  ["finished", false, "response.completed", undefined],
])(
  "a whole reply that was %s ends a Responses client's stream with the matching event",
  async (_, cutOff, lastEvent, details) => {
    const events = await askForStream(RESPONSES, GEMINI_PROVIDER, geminiBody({ cutOff }));

    expect(events.slice(0, 2).map(({ type }) => type)).toEqual([
      "response.created",
      "response.in_progress",
    ]);
    for (const { response } of events.slice(0, 2)) {
      expect(response.status).toBe("in_progress");
      expect(response).not.toHaveProperty("incomplete_details");
    }
    expect(events.at(-1).type).toBe(lastEvent);
    expect(events.at(-1).response.incomplete_details).toEqual(details);
  },
);

it("a Gemini error sent as a success passes through to a Claude client", async () => {
  const error = { code: 500, message: "Overloaded" };

  expect(await ask(CLAUDE, GEMINI_PROVIDER, { error })).toMatchObject({ error });
});

describe("a whole reply from a provider set to the Responses format", () => {
  const CALL_ITEMS = CALLS.map(({ name, args }) => ({
    type: "function_call",
    call_id: `call-${name}`,
    name,
    arguments: JSON.stringify(args),
  }));
  const responsesBody = ({ calls = [], ...ending } = {}) => ({
    id: "resp_1",
    object: "response",
    created_at: 1700000000,
    model: "m",
    status: "completed",
    error: null,
    output: [
      { type: "message", role: "assistant", content: [{ type: "output_text", text: TEXT }] },
      ...calls,
    ],
    usage: {
      input_tokens: 100,
      output_tokens: 12,
      total_tokens: 112,
      input_tokens_details: { cached_tokens: 40 },
      output_tokens_details: { reasoning_tokens: 5 },
    },
    ...ending,
  });

  it("reaches a chat client as a chat completion, with its text, tool calls and usage", async () => {
    const reply = await ask(CHAT, RESPONSES_PROVIDER, responsesBody({ calls: CALL_ITEMS }));

    expect(reply).toMatchObject({
      object: "chat.completion",
      model: "m",
      choices: [
        {
          index: 0,
          message: {
            role: "assistant",
            content: TEXT,
            tool_calls: CALLS.map(({ name, args }) => ({
              id: `call-${name}`,
              type: "function",
              function: { name, arguments: JSON.stringify(args) },
            })),
          },
          finish_reason: "tool_calls",
        },
      ],
    });
    expect(reply).not.toHaveProperty("output");
    expect(reply.usage).toEqual({
      prompt_tokens: 100,
      completion_tokens: 12,
      total_tokens: 112,
      prompt_tokens_details: { cached_tokens: 40 },
      completion_tokens_details: { reasoning_tokens: 5 },
    });
  });

  const customCall = {
    type: "custom_tool_call",
    call_id: "call-exec",
    name: "exec",
    input: PROGRAM,
  };
  const customCallStream = [
    { type: "response.output_item.done", output_index: 0, item: customCall },
    { type: "response.completed", response: { status: "completed" } },
  ].map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);

  const customCallReplies = [
    ["plain JSON", responsesBody({ output: [customCall] })],
    [
      "a stream",
      new Response(customCallStream.join(""), { headers: { "content-type": "text/event-stream" } }),
    ],
  ];

  it.each(customCallReplies)(
    "a Claude client gets no emptied custom tool call from %s",
    async (_, upstreamReply) => {
      const { content, stop_reason } = await ask(CLAUDE, RESPONSES_PROVIDER, upstreamReply);

      expect(content.filter(({ type }) => type === "tool_use")).toEqual([]);
      expect(stop_reason).toBe("end_turn");
    },
  );

  it.each(customCallReplies)(
    "a chat client gets the call to its custom tool from %s",
    async (_, upstreamReply) => {
      const tools = [{ type: "custom", custom: { name: "exec" } }];
      const client = { ...CHAT, request: { ...CHAT.request, tools } };
      const { choices } = await ask(client, RESPONSES_PROVIDER, upstreamReply);

      expect(choices).toMatchObject([
        {
          message: {
            tool_calls: [
              { id: "call-exec", type: "function", function: { name: "exec", arguments: PROGRAM } },
            ],
          },
          finish_reason: "tool_calls",
        },
      ]);
    },
  );

  it("names the requested model to a chat client when the provider names none", async () => {
    const reply = await ask(CHAT, RESPONSES_PROVIDER, responsesBody({ model: undefined }));

    expect(reply.model).toBe(RESPONSES_PROVIDER.model);
  });

  it.each([
    ["finished", "stop", {}],
    [
      "was cut off",
      "length",
      { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } },
    ],
  ])("tells a chat client that it %s", async (_, finishReason, ending) => {
    const { choices } = await ask(CHAT, RESPONSES_PROVIDER, responsesBody(ending));

    expect(choices).toMatchObject([{ message: { content: TEXT }, finish_reason: finishReason }]);
  });

  it.each([
    ["without a response around it", { error: { message: "Overloaded" } }],
    [
      "in a failed response",
      responsesBody({ status: "failed", output: [], error: { message: "Overloaded" } }),
    ],
  ])("passes an error on to a chat client: %s", async (_, body) => {
    const reply = await ask(CHAT, RESPONSES_PROVIDER, body);

    expect(reply.error).toEqual({ message: "Overloaded" });
    expect(reply).not.toHaveProperty("choices");
  });
});

describe("a provider set to another format", () => {
  const chatBody = {
    id: "chatcmpl-1",
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", content: TEXT }, finish_reason: "length" }],
    usage: { prompt_tokens: 3, completion_tokens: 4 },
  };

  it.each([
    ["Gemini's", GEMINI_PROVIDER],
    ["Ollama's", OLLAMA_PROVIDER],
    ["Claude's", CLAUDE_PROVIDER],
  ])("that is %s but sends an OpenAI body is read as OpenAI chat", async (_, upstream) => {
    expect(await ask(RESPONSES, upstream, chatBody)).toMatchObject({
      object: "response",
      status: "incomplete",
      output: [{ type: "message", content: [{ text: TEXT }] }],
    });
    expect(await ask(CLAUDE, upstream, chatBody)).toMatchObject({
      type: "message",
      content: [{ type: "text", text: TEXT }],
      stop_reason: "max_tokens",
    });
  });

  it("that is Gemini's but streams chat chunks unasked is read as OpenAI chat", async () => {
    const [{ message, ...choice }] = chatBody.choices;
    const stream = eventStream([{ ...chatBody, choices: [{ ...choice, delta: message }] }]);

    expect(await ask(RESPONSES, GEMINI_PROVIDER, stream)).toMatchObject({
      status: "incomplete",
      output: [{ type: "message", content: [{ text: TEXT }] }],
      usage: { input_tokens: 3, output_tokens: 4 },
    });
  });

  it("that is Claude's tells a Responses client its reply was cut off", async () => {
    const message = {
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "m",
      content: [{ type: "text", text: TEXT }],
      stop_reason: "max_tokens",
      usage: { input_tokens: 3, cache_read_input_tokens: 2, output_tokens: 4 },
    };

    expect(await ask(RESPONSES, CLAUDE_PROVIDER, message)).toMatchObject({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      usage: { input_tokens: 5, output_tokens: 4 },
    });
  });

  it("that is Claude's and streams unasked still gives a Responses client the answer under its own tool names", async () => {
    const call = { type: "tool_use", id: "toolu_1", name: "search_ide", input: {} };
    const events = [
      { type: "message_start", message: { id: "msg_1", model: "m", content: [] } },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: TEXT } },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: call },
      { type: "content_block_stop", index: 1 },
      { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 4 } },
    ];
    const { output } = await ask(
      RESPONSES,
      { ...CLAUDE_PROVIDER, provider: "claude", apiKey: "sk-ant-oat01-invented" },
      eventStream(events),
    );

    expect(output).toEqual([
      expect.objectContaining({
        type: "message",
        content: [expect.objectContaining({ text: TEXT })],
      }),
      expect.objectContaining({ type: "function_call", name: "search" }),
    ]);
  });
});
