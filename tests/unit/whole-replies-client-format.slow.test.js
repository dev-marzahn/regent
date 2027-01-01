// @module-tag kind/slow
// @module-tag feature/translator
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
const { handleComboChat } = await import("../../open-sse/services/combo.js");
const { geminiChatReply } = await import("../../open-sse/translator/concerns/geminiReply.js");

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

const OPENAI_PROVIDER = { provider: "openai-compatible-chat-invented", model: "m" };

const openAIBody = (message, finishReason = "stop") => ({
  id: "chatcmpl-1",
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finishReason }],
});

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

async function askCombo(client, ...replies) {
  const response = await handleComboChat({
    body: client.request,
    models: replies.map((_, index) => String(index)),
    handleSingleModel: (_body, index) => send(client, ...replies[index], { stream: false }),
    log: { info() {}, warn() {}, error() {}, debug() {} },
    comboStrategy: "fallback",
  });
  return response.json();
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
    expect(await ask(CHAT, upstream, cutOff)).toMatchObject({
      choices: [{ finish_reason: "length" }],
    });
  });

  it.each([
    ["text", [], "stop"],
    ["tool calls", CALLS, "tool_calls"],
  ])("tells a chat client that its %s finished", async (_, calls, finishReason) => {
    expect(await ask(CHAT, upstream, bodyWith({ calls }))).toMatchObject({
      choices: [{ finish_reason: finishReason }],
    });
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
    {
      prompt_tokens: 100,
      completion_tokens: 12,
      total_tokens: 112,
      prompt_tokens_details: { cached_tokens: 40 },
      completion_tokens_details: { reasoning_tokens: 5 },
    },
  ],
  [
    "Ollama's",
    OLLAMA_PROVIDER,
    ollamaBody({ cutOff: true }),
    {
      prompt_tokens: 100,
      completion_tokens: 12,
      total_tokens: 112,
      prompt_tokens_details: { cached_tokens: 40 },
    },
  ],
])(
  "a chat client gets %s cut-off whole reply as a chat completion, with OpenAI's token counts",
  async (_, upstream, body, usage) => {
    const reply = await ask(CHAT, upstream, body);

    expect(reply).toMatchObject({
      object: "chat.completion",
      choices: [
        {
          index: 0,
          message: { role: "assistant", content: TEXT },
          finish_reason: "length",
        },
      ],
    });
    expect(reply.usage).toEqual(usage);
  },
);

it("a whole Gemini reply counts a chat client's tokens as the same reply streamed does", async () => {
  const { usage } = await ask(CHAT, GEMINI_PROVIDER, geminiBody());
  const chunks = await askForStream(CHAT, GEMINI_PROVIDER, eventStream([geminiBody()]));

  expect(chunks.findLast((chunk) => chunk.usage).usage).toEqual(usage);
});

it.each([
  ["cut off", "MAX_TOKENS"],
  ["blocked", "SAFETY"],
  ["finished", "STOP"],
])("a native Gemini client gets its own words and counts back: %s", async (_, finishReason) => {
  const body = geminiBody({ finishReason });
  const reply = geminiChatReply(await ask(CHAT, GEMINI_PROVIDER, body));

  expect(reply).toMatchObject({
    candidates: [{ finishReason }],
    usageMetadata: body.usageMetadata,
  });
});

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
    expect(await ask(CHAT, GEMINI_PROVIDER, stopped)).toMatchObject({
      choices: [{ finish_reason: "content_filter" }],
    });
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

const claudeStreamEnding = (stopReason) =>
  eventStream([
    { type: "message_start", message: { id: "msg_1", model: "m", usage: { input_tokens: 100 } } },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: TEXT } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: stopReason }, usage: { output_tokens: 12 } },
    { type: "message_stop" },
  ]);

const chatStreamWithLateUsage = (finishReason) =>
  eventStream([
    { id: "chatcmpl-1", choices: [{ index: 0, delta: { content: TEXT } }] },
    { id: "chatcmpl-1", choices: [{ index: 0, delta: {}, finish_reason: finishReason }] },
    { id: "chatcmpl-1", choices: [], usage: { prompt_tokens: 100, completion_tokens: 12 } },
  ]);

const ollamaStreamWithCall = (doneReason) => {
  const call = { function: { name: "search", arguments: { query: "gates" } } };
  const lines = [
    { message: { role: "assistant", content: TEXT }, done: false },
    { message: { role: "assistant", content: "", tool_calls: [call] }, done: false },
    { done: true, done_reason: doneReason, prompt_eval_count: 100, eval_count: 12 },
  ];
  return new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), {
    headers: { "content-type": "application/x-ndjson" },
  });
};

const TEXT_ITEM = { type: "message", content: [{ text: TEXT }] };
const TEXT_AND_CALL = [TEXT_ITEM, { type: "function_call", name: "search" }];
const FINISHED = { type: "response.completed", status: "completed", output: [TEXT_ITEM] };
const CUT_OFF = {
  type: "response.incomplete",
  status: "incomplete",
  incomplete_details: { reason: "max_output_tokens" },
  output: [TEXT_ITEM],
};

it.each([
  ["model_context_window_exceeded", CLAUDE_PROVIDER, claudeStreamEnding, CUT_OFF],
  ["max_tokens", CLAUDE_PROVIDER, claudeStreamEnding, CUT_OFF],
  ["end_turn", CLAUDE_PROVIDER, claudeStreamEnding, FINISHED],
  ["tool_use", CLAUDE_PROVIDER, claudeStreamEnding, FINISHED],
  ["stop_sequence", CLAUDE_PROVIDER, claudeStreamEnding, FINISHED],
  ["refusal", CLAUDE_PROVIDER, claudeStreamEnding, FINISHED],
  ["a reason Regent doesn't know", CLAUDE_PROVIDER, claudeStreamEnding, FINISHED],
  ["length", OPENAI_PROVIDER, chatStreamWithLateUsage, CUT_OFF],
  ["stop", OPENAI_PROVIDER, chatStreamWithLateUsage, FINISHED],
  ["content_filter", OPENAI_PROVIDER, chatStreamWithLateUsage, FINISHED],
  ["length", OLLAMA_PROVIDER, ollamaStreamWithCall, { ...CUT_OFF, output: TEXT_AND_CALL }],
  ["stop", OLLAMA_PROVIDER, ollamaStreamWithCall, { ...FINISHED, output: TEXT_AND_CALL }],
])(
  "a live stream ending in %s from %j tells a Responses client how it ended, once",
  async (reason, upstream, streamEnding, { type, ...ending }) => {
    const events = await askForStream(RESPONSES, upstream, streamEnding(reason));

    const endings = events.filter((event) => /^response\.(completed|incomplete)$/.test(event.type));
    expect(endings).toEqual([events.at(-1)]);
    expect(endings[0]).toMatchObject({
      type,
      response: {
        ...ending,
        usage: { input_tokens: 100, output_tokens: 12 },
      },
    });
    expect("incomplete_details" in endings[0].response).toBe("incomplete_details" in ending);
    expect(saveRequestDetail.mock.lastCall[0].tokens).toMatchObject({
      prompt_tokens: 100,
      completion_tokens: 12,
    });
  },
);

it.each([
  ["length", "length"],
  ["stop", "tool_calls"],
])(
  "an Ollama stream with a tool call ending in %s tells a chat client %s",
  async (doneReason, finishReason) => {
    const chunks = await askForStream(CHAT, OLLAMA_PROVIDER, ollamaStreamWithCall(doneReason));

    expect(chunks.map((chunk) => chunk.choices[0]?.finish_reason).filter(Boolean)).toEqual([
      finishReason,
    ]);
  },
);

it.each([
  ["Claude", CLAUDE],
  ["chat", CHAT],
])("a Gemini error sent as a success passes through to a %s client", async (_, client) => {
  const error = { code: 500, message: "Overloaded" };

  expect(await ask(client, GEMINI_PROVIDER, { error })).toMatchObject({ error });
});

it.each([
  [
    "Gemini aborted",
    GEMINI_PROVIDER,
    { candidates: [{ finishReason: "MALFORMED_FUNCTION_CALL" }] },
  ],
  ["Gemini cut off", GEMINI_PROVIDER, { candidates: [{ finishReason: "MAX_TOKENS" }] }],
  ["Claude cut off", CLAUDE_PROVIDER, { content: null, stop_reason: "max_tokens" }],
  ["an OpenAI provider finished", OPENAI_PROVIDER, openAIBody({ content: "" })],
])("a combo moves on from an empty whole reply that %s", async (_, upstream, emptyReply) => {
  const { choices } = await askCombo(CHAT, [upstream, emptyReply], [OLLAMA_PROVIDER, ollamaBody()]);

  expect(choices[0].message.content).toBe(TEXT);
});

it.each([
  ["an image", { images: [{ type: "image_url", image_url: { url: IMAGE_URL } }] }],
  ["audio", { audio: { id: "audio-1", data: "YXVkaW8=" } }],
  ["a refusal", { refusal: "I can't help with that." }],
  ["thinking", { reasoning: THINKING }],
])("a combo keeps a whole reply without text that holds %s", async (_, output) => {
  const { choices } = await askCombo(
    CHAT,
    [OPENAI_PROVIDER, openAIBody({ content: null, ...output })],
    [OLLAMA_PROVIDER, ollamaBody()],
  );

  expect(choices[0].message).toMatchObject(output);
});

const REFUSAL = "I can't help with that.";
const LINKED_IMAGE_URL = "https://images.example/gate(1).png?size=large";
const chatImage = (url) => ({ type: "image_url", image_url: { url } });
const IMAGE_MARKDOWN = `\n![image](${IMAGE_URL})\n`;
const LINKED_IMAGE_MARKDOWN = "\n[image](https://images.example/gate%281%29.png?size=large)\n";
const BACKSLASH_IMAGE_MARKDOWN =
  "\n[image](https://images.example/gate?name=a%5C.png&folder=b%5C)\n";

const claudeText = (text) => ({ type: "text", text });
const responsesText = (text) => ({ type: "output_text", text, annotations: [] });
const responsesRefusal = { type: "refusal", refusal: REFUSAL };

const chatStreamOf = ({ tool_calls: calls, refusal, ...message }, finishReason = "stop") => {
  const refusalPieces = typeof refusal === "string" ? refusal.split(/(?<= )/) : [refusal];
  const deltas = [
    message,
    ...refusalPieces.map((piece) => ({ refusal: piece })),
    { tool_calls: calls?.map((call, index) => ({ index, ...call })) },
  ];
  return eventStream([
    ...deltas.map((delta) => ({ id: "chatcmpl-1", model: "m", choices: [{ index: 0, delta }] })),
    { id: "chatcmpl-1", choices: [{ index: 0, delta: {}, finish_reason: finishReason }] },
  ]);
};

describe.each([
  ["answered with JSON", OPENAI_PROVIDER, openAIBody],
  ["streamed unasked", OPENAI_PROVIDER, chatStreamOf],
  ["collected from an always-streaming provider", ALWAYS_STREAMING_PROVIDER, chatStreamOf],
])("a whole chat reply %s", (_, upstream, replyWith) => {
  it.each([
    ["a refusal", { refusal: REFUSAL }, [claudeText(REFUSAL)], [responsesRefusal]],
    [
      "an image",
      { images: [chatImage(IMAGE_URL)] },
      [claudeText(IMAGE_MARKDOWN)],
      [responsesText(IMAGE_MARKDOWN)],
    ],
    [
      "a linked image",
      { images: [chatImage(LINKED_IMAGE_URL)] },
      [claudeText(LINKED_IMAGE_MARKDOWN)],
      [responsesText(LINKED_IMAGE_MARKDOWN)],
    ],
    [
      "a linked image whose address holds backslashes",
      { images: [chatImage("https://images.example/gate?name=a\\.png&folder=b\\")] },
      [claudeText(BACKSLASH_IMAGE_MARKDOWN)],
      [responsesText(BACKSLASH_IMAGE_MARKDOWN)],
    ],
  ])(
    "holding only %s reaches Claude and Responses clients, and their combo keeps it",
    async (_, output, claudeContent, responsesContent) => {
      const kept = [upstream, replyWith({ content: null, ...output })];
      const next = [OLLAMA_PROVIDER, ollamaBody()];

      expect((await askCombo(CLAUDE, kept, next)).content).toEqual(claudeContent);
      expect((await askCombo(RESPONSES, kept, next)).output).toEqual([
        responsesMessage(...responsesContent),
      ]);
      expect(providerFetch).toHaveBeenCalledTimes(2);
    },
  );

  it("keeps its thinking, text, refusal, images and tool calls, in that order", async () => {
    const call = {
      id: "call-search",
      function: { name: "search", arguments: '{"query":"gates"}' },
    };
    const reply = replyWith(
      {
        reasoning_content: THINKING,
        content: TEXT,
        refusal: REFUSAL,
        images: [chatImage(IMAGE_URL), chatImage(LINKED_IMAGE_URL)],
        tool_calls: [call],
      },
      "tool_calls",
    );
    const imagesText = IMAGE_MARKDOWN + LINKED_IMAGE_MARKDOWN;

    expect(await ask(CLAUDE, upstream, reply)).toMatchObject({
      content: [
        { type: "thinking", thinking: THINKING },
        claudeText(TEXT),
        claudeText(REFUSAL),
        claudeText(imagesText),
        { type: "tool_use", name: "search", input: { query: "gates" } },
      ],
      stop_reason: "tool_use",
    });
    expect((await ask(RESPONSES, upstream, reply)).output.slice(-2)).toEqual([
      responsesMessage(responsesText(TEXT), responsesRefusal, responsesText(imagesText)),
      expect.objectContaining({ type: "function_call", name: "search" }),
    ]);
  });

  it.each([
    ["nothing", {}],
    ["empty values", { refusal: "", images: [] }],
    ["values of the wrong type", { refusal: { text: REFUSAL }, images: "image" }],
    [
      "images without a usable address",
      {
        images: [
          null,
          "image",
          {},
          { image_url: null },
          ...[
            undefined,
            7,
            "",
            "gate.png",
            "javascript:alert(1)",
            "file:///etc/hosts",
            "data:text/html;base64,aW1n",
            "data:image/png;base64,aW1n) [click](https://example.com",
            "data:image/png)[;base64,aW1n",
            "data:image/png;base64,====",
            "data:image/png;base64,aW=1n",
          ].map(chatImage),
        ],
      },
    ],
  ])("reads the same with %s for a refusal and images", async (_, output) => {
    const reply = replyWith({ content: TEXT, ...output });

    expect((await ask(CLAUDE, upstream, reply)).content).toEqual([claudeText(TEXT)]);
    expect((await ask(RESPONSES, upstream, reply)).output).toEqual([
      responsesMessage(responsesText(TEXT)),
    ]);
  });
});

it("a chat client gets the refusal and images of a reply streamed unasked", async () => {
  const output = { refusal: REFUSAL, images: [chatImage(IMAGE_URL), chatImage(LINKED_IMAGE_URL)] };
  const { choices } = await ask(CHAT, OPENAI_PROVIDER, chatStreamOf(output));

  expect(choices[0].message).toEqual({ role: "assistant", content: "", ...output });
});

it("a combo keeps a whole reply that holds its text beside the message", async () => {
  const { choices } = await askCombo(
    CHAT,
    [OPENAI_PROVIDER, { choices: [{ index: 0, text: TEXT, finish_reason: "stop" }] }],
    [OLLAMA_PROVIDER, ollamaBody()],
  );

  expect(choices[0].text).toBe(TEXT);
});

it.each([
  ["length", 500],
  ["length", 400],
  ["stop", 429],
  ["stop", 400],
])(
  "a combo returns the empty whole reply ending in %s when the next model fails with %i",
  async (finishReason, status) => {
    const emptyReply = openAIBody({ content: "" }, finishReason);
    const failure = Response.json({ error: { message: "down" } }, { status });

    const reply = await askCombo(CHAT, [OPENAI_PROVIDER, emptyReply], [OLLAMA_PROVIDER, failure]);

    expect(reply).not.toHaveProperty("error");
    expect(reply.choices).toMatchObject(emptyReply.choices);
  },
);

const claudeReply = (content, stopReason = "end_turn") => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "m",
  content,
  stop_reason: stopReason,
  usage: { input_tokens: 3, output_tokens: 4 },
});
const responsesReply = (output, status = "completed") => ({
  id: "resp_1",
  object: "response",
  model: "m",
  status,
  output,
  usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
});
const responsesMessage = (...content) => ({ type: "message", role: "assistant", content });

const EMPTY_CLAUDE_REPLIES = [
  ["no blocks, end_turn", claudeReply([])],
  ["no blocks, max_tokens", claudeReply([], "max_tokens")],
  ["no blocks, refusal", claudeReply([], "refusal")],
  ["no blocks, an unknown ending", claudeReply([], "invented_ending")],
  ["a text block of spaces", claudeReply([{ type: "text", text: " \n" }])],
  ["thinking without text or signature", claudeReply([{ type: "thinking", thinking: "" }])],
];
const EMPTY_RESPONSES_REPLIES = [
  ["no items, completed", responsesReply([])],
  ["no items, incomplete", responsesReply([], "incomplete")],
  ["no items, failed", responsesReply([], "failed")],
  ["a message without parts", responsesReply([responsesMessage()])],
  [
    "a message of spaces",
    responsesReply([responsesMessage({ type: "output_text", text: " " })], "incomplete"),
  ],
  ["reasoning without text", responsesReply([{ type: "reasoning", summary: [] }])],
];

it.each(EMPTY_CLAUDE_REPLIES)(
  "a Claude client's combo moves on from an empty whole reply: %s",
  async (_, emptyReply) => {
    const reply = await askCombo(
      CLAUDE,
      [CLAUDE_PROVIDER, emptyReply],
      [OLLAMA_PROVIDER, ollamaBody()],
    );

    expect(reply.content).toContainEqual({ type: "text", text: TEXT });
  },
);

it.each(EMPTY_RESPONSES_REPLIES)(
  "a Responses client's combo moves on from an empty whole reply: %s",
  async (_, emptyReply) => {
    const reply = await askCombo(
      RESPONSES,
      [RESPONSES_PROVIDER, emptyReply],
      [OLLAMA_PROVIDER, ollamaBody()],
    );

    expect(reply.output).toContainEqual(
      expect.objectContaining({ content: [expect.objectContaining({ text: TEXT })] }),
    );
  },
);

it.each([
  ["thinking", { type: "thinking", thinking: THINKING }],
  ["signed thinking without text", { type: "thinking", thinking: "", signature: "c2ln" }],
  ["redacted thinking", { type: "redacted_thinking", data: "cmVkYWN0ZWQ=" }],
  ["a tool call", { type: "tool_use", id: "toolu_1", name: "search", input: {} }],
  ["a server tool call", { type: "server_tool_use", id: "s_1", name: "web_search", input: {} }],
  [
    "an image",
    { type: "image", source: { type: "base64", media_type: "image/png", data: "aW1n" } },
  ],
  ["an unknown block", { type: "constructor" }],
  ["a block without a type", { invented: true }],
  ["null for a block", null],
])("a Claude client's combo keeps a whole reply without text that holds %s", async (_, block) => {
  const reply = await askCombo(
    CLAUDE,
    [CLAUDE_PROVIDER, claudeReply([block])],
    [OLLAMA_PROVIDER, ollamaBody()],
  );

  expect(reply.content).toEqual([block]);
});

const REASONING_SUMMARY = [{ type: "summary_text", text: THINKING }];

it.each([
  ["reasoning", responsesReply([{ type: "reasoning", summary: REASONING_SUMMARY }])],
  [
    "encrypted reasoning",
    responsesReply([{ type: "reasoning", summary: [], encrypted_content: "ZW5j" }]),
  ],
  [
    "a function call",
    responsesReply([{ type: "function_call", call_id: "c_1", name: "search", arguments: "{}" }]),
  ],
  [
    "a custom tool call",
    responsesReply([{ type: "custom_tool_call", call_id: "c_1", name: "exec", input: "" }]),
  ],
  ["an image", responsesReply([{ type: "image_generation_call", id: "ig_1", result: "aW1n" }])],
  [
    "a refusal",
    responsesReply([responsesMessage({ type: "refusal", refusal: "I can't help with that." })]),
  ],
  ["an unknown item", responsesReply([{ type: "invented_item" }])],
  ["an unknown message part", responsesReply([responsesMessage({ type: "invented_part" })])],
  ["null for an item", responsesReply([null])],
  ["null for a message part", responsesReply([responsesMessage(null)])],
  ["nothing yet, queued", responsesReply([], "queued")],
  ["nothing yet, in progress", responsesReply([], "in_progress")],
])("a Responses client's combo keeps a whole reply without text that holds %s", async (_, kept) => {
  const reply = await askCombo(
    RESPONSES,
    [RESPONSES_PROVIDER, kept],
    [OLLAMA_PROVIDER, ollamaBody()],
  );

  expect(reply).toMatchObject({ status: kept.status, output: kept.output });
});

it.each([
  ["Claude", CLAUDE, CLAUDE_PROVIDER, claudeReply([], "max_tokens"), 500],
  ["Claude", CLAUDE, CLAUDE_PROVIDER, claudeReply([], "refusal"), 400],
  ["Responses", RESPONSES, RESPONSES_PROVIDER, responsesReply([], "incomplete"), 500],
  ["Responses", RESPONSES, RESPONSES_PROVIDER, responsesReply([]), 400],
])(
  "a %s client gets the first empty whole reply when the later models fail",
  async (_, client, upstream, emptyReply, status) => {
    const failure = Response.json({ error: { message: "down" } }, { status });

    const reply = await askCombo(client, [upstream, emptyReply], [OLLAMA_PROVIDER, failure]);

    expect(reply).toMatchObject(emptyReply);
    expect(reply).not.toHaveProperty("error");
  },
);

it.each([
  [
    "chat",
    CHAT,
    OPENAI_PROVIDER,
    openAIBody({ content: "" }, "length"),
    openAIBody({ content: "" }),
  ],
  ["Claude", CLAUDE, CLAUDE_PROVIDER, claudeReply([], "max_tokens"), claudeReply([])],
  [
    "Responses",
    RESPONSES,
    RESPONSES_PROVIDER,
    responsesReply([], "incomplete"),
    responsesReply([]),
  ],
])(
  "a %s client gets the first empty whole reply when every model answers empty",
  async (_, client, upstream, first, last) => {
    expect(await askCombo(client, [upstream, first], [upstream, last])).toMatchObject(first);
  },
);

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

  const claudeMessage = (stopReason, blocks = []) => ({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "m",
    content: [{ type: "text", text: TEXT }, ...blocks],
    stop_reason: stopReason,
    usage: { input_tokens: 3, cache_read_input_tokens: 2, output_tokens: 4 },
  });

  it.each(["max_tokens", "model_context_window_exceeded"])(
    "that is Claude's tells a Responses client its reply was cut off: %s",
    async (stopReason) => {
      expect(await ask(RESPONSES, CLAUDE_PROVIDER, claudeMessage(stopReason))).toMatchObject({
        status: "incomplete",
        incomplete_details: { reason: "max_output_tokens" },
        usage: { input_tokens: 5, output_tokens: 4 },
      });
    },
  );

  const claudeCall = { type: "tool_use", id: "toolu_1", name: "search", input: {} };

  it.each([
    ["max_tokens", [], "length"],
    ["max_tokens", [claudeCall], "length"],
    ["model_context_window_exceeded", [], "length"],
    ["refusal", [], "content_filter"],
    ["end_turn", [], "stop"],
    ["stop_sequence", [], "stop"],
    ["a reason Regent doesn't know", [], "stop"],
    ["tool_use", [claudeCall], "tool_calls"],
  ])(
    "that is Claude's tells a chat client how its reply ended: %s with calls %j",
    async (stopReason, calls, finishReason) => {
      const reply = await ask(CHAT, CLAUDE_PROVIDER, claudeMessage(stopReason, calls));

      expect(reply.choices).toMatchObject([
        { message: { content: TEXT }, finish_reason: finishReason },
      ]);
      expect(reply.usage).toEqual({
        prompt_tokens: 5,
        completion_tokens: 4,
        total_tokens: 9,
        prompt_tokens_details: { cached_tokens: 2 },
      });
    },
  );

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
