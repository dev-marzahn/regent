import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { handleComboChat, handleFusionChat } = await import("../../open-sse/services/combo.js");
const { geminiChatReply, transformOpenAISSEToGeminiSSE } =
  await import("../../open-sse/translator/concerns/geminiReply.js");
const { detectFormatByEndpoint } = await import("../../open-sse/translator/formats.js");
const { transformToOllama } = await import("../../open-sse/utils/ollamaTransform.js");

const NOTE = "\n[Image left out: it can't be passed on in this reply.]\n";
const TEXT = "Two gates:";
const THINKING = "Sketch first.";
const PNG = { mimeType: "image/png", data: "Zmlyc3QtaW1hZ2U=" };
const JPEG = { mimeType: "image/jpeg", data: "c2Vjb25kLWltYWdlIQ==" };
const LINK = "https://images.example/gate.png";
const CLIENT_TOOL = `mcp__gates__${"search".repeat(12)}`;

const imageAt = (url) => ({ type: "image_url", image_url: { url } });
const dataUri = ({ mimeType, data }) => `data:${mimeType};base64,${data}`;

const CHAT_PROVIDER = { provider: "openai-compatible-chat-invented", model: "m" };
const ALWAYS_STREAMING_PROVIDER = { provider: "api-airforce", model: "m" };
const GEMINI_PROVIDER = { provider: "gemini", model: "gemini-2.5-flash" };

const eventStream = (events) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

const CHAT_USAGE = {
  prompt_tokens: 100,
  completion_tokens: 12,
  total_tokens: 112,
  prompt_tokens_details: { cached_tokens: 40 },
  completion_tokens_details: { reasoning_tokens: 5 },
};
const GEMINI_USAGE = {
  promptTokenCount: 100,
  candidatesTokenCount: 7,
  totalTokenCount: 112,
  thoughtsTokenCount: 5,
  cachedContentTokenCount: 40,
};

const chatMessage = ({ images, calls = [], text = TEXT, thinking = THINKING }) => ({
  content: text,
  reasoning_content: thinking,
  images: images.map((image) => imageAt(dataUri(image))),
  tool_calls: calls.map(({ name, args }, index) => ({
    index,
    id: `call-${index}`,
    type: "function",
    function: { name, arguments: JSON.stringify(args) },
  })),
});

const chatBody = (message, finish = "stop") => ({
  id: "chatcmpl-1",
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: finish }],
  usage: CHAT_USAGE,
});

const chatStream = (message, finish = "stop") =>
  eventStream([
    { id: "chatcmpl-1", model: "m", choices: [{ index: 0, delta: message }] },
    {
      id: "chatcmpl-1",
      model: "m",
      choices: [{ index: 0, delta: {}, finish_reason: finish }],
      usage: CHAT_USAGE,
    },
  ]);

const geminiParts = ({ images, calls = [], text = TEXT, thinking = THINKING }) => [
  ...(thinking ? [{ text: thinking, thought: true }] : []),
  ...(text ? [{ text }] : []),
  ...images.map((inlineData) => ({ inlineData })),
  ...calls.map((functionCall) => ({ functionCall })),
];

const geminiBody = (content) => ({
  candidates: [{ content: { role: "model", parts: geminiParts(content) }, finishReason: "STOP" }],
  usageMetadata: GEMINI_USAGE,
});

const geminiStream = (content) =>
  eventStream([
    ...geminiParts(content).map((part) => ({ candidates: [{ content: { parts: [part] } }] })),
    { candidates: [{ finishReason: "STOP" }], usageMetadata: GEMINI_USAGE },
  ]);

const MESSAGES = [{ role: "user", content: "Draw two gates" }];
const TOOL_PARAMETERS = { type: "object", properties: { query: { type: "string" } } };
const CHAT_TOOLS = [
  { type: "function", function: { name: CLIENT_TOOL, parameters: TOOL_PARAMETERS } },
];

const antigravityRequest = {
  userAgent: "antigravity",
  request: {
    contents: [{ role: "user", parts: [{ text: "Draw two gates" }] }],
    tools: [{ functionDeclarations: [{ name: CLIENT_TOOL, parameters: TOOL_PARAMETERS }] }],
  },
};

async function send(client, { provider, model }, reply) {
  providerFetch.mockImplementationOnce(async () =>
    reply instanceof Response ? reply.clone() : Response.json(reply),
  );
  const body = { ...structuredClone(client.request), model };
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: {
      apiKey: "sk-invented",
      accessToken: "invented-token",
      projectId: "invented-project",
    },
    clientRawRequest: { endpoint: client.endpoint, body, headers: client.headers ?? {} },
    connectionId: "test-connection",
    sourceFormatOverride: detectFormatByEndpoint(client.endpoint, body),
  });
  return response;
}

const CHAT_REQUEST = { messages: MESSAGES, tools: CHAT_TOOLS, stream: false };

const GEMINI = {
  endpoint: "/v1beta/models/m:generateContent",
  request: CHAT_REQUEST,
  read: async (response) => geminiChatReply(await response.json(), "m"),
};
const OLLAMA = {
  endpoint: "/v1/api/chat",
  request: CHAT_REQUEST,
  read: async (response) => (await transformToOllama(response, "m")).json(),
};
const ANTIGRAVITY = {
  endpoint: "/v1/chat/completions",
  headers: { accept: "application/json" },
  request: antigravityRequest,
  read: (response) => response.json(),
};
const ANTIGRAVITY_STREAMING = { ...ANTIGRAVITY, headers: {} };
const STREAMING_CHAT_REQUEST = { ...CHAT_REQUEST, stream: true };
const GEMINI_STREAMING = {
  endpoint: "/v1beta/models/m:streamGenerateContent",
  request: STREAMING_CHAT_REQUEST,
};
const OLLAMA_STREAMING = { ...OLLAMA, request: STREAMING_CHAT_REQUEST };
const CHAT = { endpoint: "/v1/chat/completions", request: CHAT_REQUEST };

const ask = async (client, upstream, reply) => client.read(await send(client, upstream, reply));

const eventsOf = (text) =>
  [...text.matchAll(/^data: (\{.+)$/gm)].map(([, data]) => JSON.parse(data));

const googleParts = (images) =>
  images.map((image) => (typeof image === "string" ? { text: image } : { inlineData: image }));

beforeEach(() => providerFetch.mockReset());

const CONTENT = {
  images: [PNG, JPEG],
  calls: [
    { name: CLIENT_TOOL, args: { query: "gates" } },
    { name: CLIENT_TOOL, args: { query: "walls" } },
  ],
};

const JSON_REPLIES = [
  ["a chat JSON body", CHAT_PROVIDER, (content) => chatBody(chatMessage(content))],
  ["a Gemini body", GEMINI_PROVIDER, geminiBody],
];
const REPLIES = [
  ...JSON_REPLIES,
  ["a chat stream sent unasked", CHAT_PROVIDER, (content) => chatStream(chatMessage(content))],
  ["a Gemini stream sent unasked", GEMINI_PROVIDER, geminiStream],
  [
    "a stream collected from an always-streaming provider",
    ALWAYS_STREAMING_PROVIDER,
    (content) => chatStream(chatMessage(content)),
  ],
];

describe.each(JSON_REPLIES)("a streaming client that gets %s", (_, upstream, replyWith) => {
  it("reads the images as inlineData when it speaks Gemini", async () => {
    const response = await send(GEMINI_STREAMING, upstream, replyWith(CONTENT));
    const parts = eventsOf(await transformOpenAISSEToGeminiSSE(response, "m").text()).flatMap(
      ({ candidates }) => candidates[0].content.parts,
    );

    expect(parts.filter(({ inlineData }) => inlineData)).toEqual(googleParts(CONTENT.images));
    expect(JSON.stringify(parts)).not.toContain("![image]");
  });

  it("reads the images as raw base64 when it speaks Ollama", async () => {
    const response = await send(OLLAMA_STREAMING, upstream, replyWith(CONTENT));
    const lines = (await (await transformToOllama(response, "m")).text()).trim().split("\n");
    const messages = lines.map((line) => JSON.parse(line).message);

    expect(messages.flatMap(({ images }) => images ?? [])).toEqual([PNG.data, JPEG.data]);
    expect(messages.map(({ content }) => content).join("")).toBe(TEXT);
  });
});

describe.each(REPLIES)("the images of %s", (_, upstream, replyWith) => {
  it("reach a Gemini client as inlineData, with everything around them", async () => {
    const reply = await ask(GEMINI, upstream, replyWith(CONTENT));

    expect(reply.candidates).toEqual([
      {
        index: 0,
        finishReason: "STOP",
        content: {
          role: "model",
          parts: [
            { text: THINKING, thought: true },
            { text: TEXT },
            ...googleParts(CONTENT.images),
            ...CONTENT.calls.map((call) => ({ functionCall: expect.objectContaining(call) })),
          ],
        },
      },
    ]);
    expect(reply.usageMetadata).toEqual(GEMINI_USAGE);
  });

  it("reach an Ollama client as raw base64, with everything around them", async () => {
    expect(await ask(OLLAMA, upstream, replyWith(CONTENT))).toMatchObject({
      message: {
        content: TEXT,
        images: [PNG.data, JPEG.data],
        tool_calls: CONTENT.calls.map(({ name, args }) => ({
          function: { name, arguments: args },
        })),
      },
      done: true,
      done_reason: "stop",
      prompt_eval_count: 100,
      eval_count: 12,
    });
  });

  it("are all a client gets when the reply holds nothing else", async () => {
    const reply = replyWith({ images: [PNG], text: "", thinking: "" });

    const { candidates } = await ask(GEMINI, upstream, reply);
    expect(candidates[0].content.parts).toEqual(googleParts([PNG]));
    expect((await ask(OLLAMA, upstream, reply)).message).toEqual({
      role: "assistant",
      content: "",
      images: [PNG.data],
    });
  });
});

describe.each(REPLIES)("an Antigravity client that gets %s", (_, upstream, replyWith) => {
  it("reads it whole in its own format", async () => {
    const reply = await ask(ANTIGRAVITY, upstream, replyWith(CONTENT));

    expect(Object.keys(reply)).toEqual(["response"]);
    expect(reply.response).toEqual({
      candidates: [
        {
          finishReason: "STOP",
          content: {
            role: "model",
            parts: [
              { text: THINKING, thought: true },
              { text: TEXT },
              ...googleParts(CONTENT.images),
              ...CONTENT.calls.map((functionCall) => ({ functionCall })),
            ],
          },
        },
      ],
      usageMetadata: GEMINI_USAGE,
      modelVersion: expect.any(String),
      responseId: expect.any(String),
    });
  });
});

it.each([
  ["stop", "STOP"],
  ["length", "MAX_TOKENS"],
  ["content_filter", "SAFETY"],
  ["tool_calls", "STOP"],
])(
  "an Antigravity client reads the same reply whole as streamed when it ends in %s",
  async (finish, finishReason) => {
    const message = chatMessage(CONTENT);
    const whole = await ask(ANTIGRAVITY, CHAT_PROVIDER, chatBody(message, finish));
    const streamed = await send(ANTIGRAVITY_STREAMING, CHAT_PROVIDER, chatStream(message, finish));
    const events = eventsOf(await streamed.text()).map(({ response }) => response);

    const [candidate] = whole.response.candidates;
    expect(candidate.content.parts).toEqual(
      events.flatMap(({ candidates }) => candidates[0].content.parts),
    );
    expect(candidate.finishReason).toBe(finishReason);
    expect(events.at(-1).candidates[0].finishReason).toBe(finishReason);
    expect(whole.response.usageMetadata).toEqual(events.at(-1).usageMetadata);
  },
);

it("a streaming Antigravity client gets its own format when the provider answers with JSON", async () => {
  const reply = await ask(ANTIGRAVITY_STREAMING, CHAT_PROVIDER, chatBody(chatMessage(CONTENT)));

  expect(reply.response.candidates[0].content.parts).toEqual(
    expect.arrayContaining(googleParts(CONTENT.images)),
  );
});

it("an Antigravity client gets a stream when it asks an always-streaming provider for one", async () => {
  const response = await send(
    ANTIGRAVITY_STREAMING,
    ALWAYS_STREAMING_PROVIDER,
    chatStream(chatMessage(CONTENT)),
  );

  expect(response.headers.get("content-type")).toContain("text/event-stream");
});

it("an Antigravity client reads thinking, text parts and object arguments vendors send their own way", async () => {
  const { response } = await ask(
    ANTIGRAVITY,
    CHAT_PROVIDER,
    chatBody(
      {
        reasoning: THINKING,
        content: [{ type: "text", text: TEXT }],
        tool_calls: [{ id: "c", function: { name: CLIENT_TOOL, arguments: { query: "gates" } } }],
      },
      null,
    ),
  );

  expect(response.candidates[0]).toEqual({
    finishReason: "STOP",
    content: {
      role: "model",
      parts: [
        { text: THINKING, thought: true },
        { text: TEXT },
        { functionCall: { name: CLIENT_TOOL, args: { query: "gates" } } },
      ],
    },
  });
});

describe.each([
  ["Gemini", GEMINI, ({ candidates }) => candidates[0].content.parts],
  ["Antigravity", ANTIGRAVITY, ({ response }) => response.candidates[0].content.parts],
])("a %s client", (_, client, partsOf) => {
  it("reads the line for each image that can't be passed on, never fetched", async () => {
    const images = [
      imageAt(LINK),
      imageAt(dataUri(PNG)),
      null,
      {},
      imageAt(42),
      imageAt("data:image/png;base64,not base64!"),
    ];
    const reply = await ask(client, CHAT_PROVIDER, chatBody({ content: TEXT, images }));

    expect(partsOf(reply)).toEqual([
      { text: TEXT },
      ...googleParts([NOTE, PNG, NOTE, NOTE, NOTE, NOTE]),
    ]);
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });
});

it("an Ollama client reads the line for each image that can't be passed on, never fetched", async () => {
  const images = [imageAt(LINK), imageAt(dataUri(PNG)), null, imageAt("data:image/png;base64,!")];
  const { message } = await ask(OLLAMA, CHAT_PROVIDER, chatBody({ content: TEXT, images }));

  expect(message).toEqual({
    role: "assistant",
    content: TEXT + NOTE.repeat(3),
    images: [PNG.data],
  });
  expect(providerFetch).toHaveBeenCalledTimes(1);
});

it.each([
  ["whole", geminiBody],
  ["streamed unasked", geminiStream],
])("a chat client still reads a Gemini image as Markdown: %s", async (_, replyWith) => {
  const response = await send(CHAT, GEMINI_PROVIDER, replyWith({ images: [PNG] }));
  const { message } = (await response.json()).choices[0];

  expect(message.content).toBe(`${TEXT}\n![image](${dataUri(PNG)})\n`);
  expect(message).not.toHaveProperty("images");
});

it("an Antigravity client gets a provider's error body as it came", async () => {
  const error = { message: "invented failure" };

  expect(await ask(ANTIGRAVITY, CHAT_PROVIDER, { error })).toMatchObject({ error });
});

const log = { info() {}, warn() {}, error() {}, debug() {} };

function askComboOf(handleCombo, replies, options) {
  const sent = [];
  const answer = handleCombo({
    body: antigravityRequest,
    models: replies.map((_, index) => String(index)),
    handleSingleModel: (body, index) => {
      sent.push(body);
      return send(ANTIGRAVITY, CHAT_PROVIDER, replies[Number(index)]);
    },
    log,
    ...options,
  });
  return { answer, sent };
}

it.each([
  ["empty", chatBody({ content: " " }), TEXT],
  ["only an image", chatBody({ content: "", images: [imageAt(dataUri(PNG))] }), undefined],
  ["only thinking", chatBody({ content: "", reasoning_content: THINKING }), THINKING],
])("an Antigravity client's combo judges a whole reply: %s", async (_, first, text) => {
  const next = chatBody({ content: TEXT });
  const { answer } = askComboOf(handleComboChat, [first, next], { comboStrategy: "fallback" });

  const { response } = await (await answer).json();
  expect(response.candidates[0].content.parts[0].text).toBe(text);
});

it("an Antigravity client's fusion reads each panel answer without its thinking", async () => {
  const panel = ["North gate.", "South gate."].map((content) =>
    chatBody({ content, reasoning_content: THINKING }),
  );
  const { answer, sent } = askComboOf(handleFusionChat, panel, { judgeModel: "0" });
  await answer;

  const judged = JSON.stringify(sent.at(-1));
  expect(sent).toHaveLength(3);
  expect(judged).toContain("North gate.");
  expect(judged).toContain("South gate.");
  expect(judged).not.toContain(THINKING);
});

const IMAGE_MODELS = [
  { provider: "antigravity", model: "gemini-3.1-flash-image" },
  { provider: "gemini-cli", model: "gemini-2.5-flash-image" },
];
const CHAT_STREAMING = { ...CHAT, request: STREAMING_CHAT_REQUEST };
const CLAUDE_STREAMING = {
  endpoint: "/v1/messages",
  request: { messages: MESSAGES, max_tokens: 100, stream: true },
};
const RESPONSES_STREAMING = {
  endpoint: "/v1/responses",
  request: { input: "Draw two gates", stream: true },
};
const DRAWING_AS_MARKDOWN = `${TEXT}\n![image](${dataUri(PNG)})\n`;
const wrappedGeminiBody = (content) => ({ response: geminiBody(content) });
const BLOCKED_PROMPT = {
  response: {
    promptFeedback: { blockReason: "PROHIBITED_CONTENT" },
    usageMetadata: { promptTokenCount: 100, totalTokenCount: 100 },
  },
};

async function streamedEvents(client, upstream, reply) {
  const response = await send(client, upstream, reply);
  expect(response.headers.get("content-type")).toContain("text/event-stream");
  return eventsOf(await response.text());
}

const errorEvent = (events) => events.find(({ error }) => error)?.error;
const rateLimited = (message) => ({
  message,
  type: "rate_limit_error",
  code: "rate_limit_exceeded",
});

const STREAMING_CLIENTS = [
  [
    "chat",
    {
      ...CHAT_STREAMING,
      errorIn: errorEvent,
      errorFor: rateLimited,
      finishOf: ({ choices }) => choices?.[0]?.finish_reason,
      finishes: { stop: "stop", blocked: "content_filter" },
    },
  ],
  [
    "Claude",
    {
      ...CLAUDE_STREAMING,
      errorIn: errorEvent,
      errorFor: rateLimited,
      finishOf: ({ delta }) => delta?.stop_reason,
      finishes: { stop: "end_turn", blocked: "refusal" },
    },
  ],
  [
    "Responses",
    {
      ...RESPONSES_STREAMING,
      errorIn: (events) => events.find(({ type }) => type === "response.failed")?.response.error,
      errorFor: rateLimited,
      finishOf: ({ type, response }) =>
        type === "response.completed" ? "completed" : response?.incomplete_details?.reason,
      finishes: { stop: "completed", blocked: "content_filter" },
    },
  ],
  [
    "Gemini",
    {
      ...GEMINI_STREAMING,
      convert: (response) => transformOpenAISSEToGeminiSSE(response, "m"),
      errorIn: errorEvent,
      errorFor: (message) => ({ code: 429, message, status: "RESOURCE_EXHAUSTED" }),
      finishOf: ({ candidates }) => candidates?.[0].finishReason,
      finishes: { stop: "STOP", blocked: "SAFETY" },
    },
  ],
  [
    "Ollama",
    {
      ...OLLAMA_STREAMING,
      convert: (response) => transformToOllama(response, "m"),
      errorIn: errorEvent,
      errorFor: (message) => message,
      finishOf: ({ done_reason }) => done_reason,
      finishes: { stop: "stop", blocked: "stop" },
    },
  ],
];

async function readStream({ convert = (response) => response, ...client }, upstream, reply) {
  const text = await (await convert(await send(client, upstream, reply))).text();
  return [...text.matchAll(/^(?:data: )?(\{.+)$/gm)].map(([, json]) => JSON.parse(json));
}

describe.each(STREAMING_CLIENTS)(
  "the error of a 200 reply to a streaming %s client",
  (_, client) => {
    it("never carries the provider key it echoes", async () => {
      const error = { message: "bad key sk-invented" };
      const events = await readStream(client, CHAT_PROVIDER, { error });

      expect(JSON.stringify(events)).toContain("bad key [REDACTED]");
      expect(JSON.stringify(events)).not.toContain("sk-invented");
    });

    it("is text when the provider sends an object without a message", async () => {
      const events = await readStream(client, CHAT_PROVIDER, { error: { reason: "invented" } });
      const error = client.errorIn(events);

      expect(error.message ?? error).toBe('{"reason":"invented"}');
    });
  },
);

it.each([
  ["a numeric code", { code: 503, message: "busy" }, 503, "UNAVAILABLE"],
  ["only a known type", { type: "authentication_error", message: "busy" }, 401, "UNAUTHENTICATED"],
  ["an unknown type", { type: "upstream_error", message: "busy" }, 502, "UNAVAILABLE"],
  ["only text", "busy", 502, "UNAVAILABLE"],
])(
  "a streaming Gemini client reads Google's error shape from an error with %s",
  async (_, error, code, status) => {
    const stream = transformOpenAISSEToGeminiSSE(eventStream([{ error }]), "m");

    expect(eventsOf(await stream.text())).toEqual([{ error: { code, message: "busy", status } }]);
  },
);

it("a streaming Claude client keeps the content of a message that also has an error", async () => {
  const message = {
    type: "message",
    role: "assistant",
    content: [{ type: "text", text: TEXT }],
    error: { message: "invented warning" },
  };
  const upstream = { provider: "anthropic-compatible-invented", model: "m" };
  const events = await readStream(CLAUDE_STREAMING, upstream, message);

  expect(events.map(({ delta }) => delta?.text ?? "").join("")).toBe(TEXT);
});

describe.each(IMAGE_MODELS)("a client that streams from $model on $provider", (upstream) => {
  const drawing = wrappedGeminiBody({ images: [PNG] });

  it("reads Gemini events, while the provider is asked for a whole reply", async () => {
    const response = await send(GEMINI_STREAMING, upstream, drawing);
    const events = eventsOf(await transformOpenAISSEToGeminiSSE(response, "m").text());

    expect(events.flatMap(({ candidates }) => candidates[0].content.parts)).toEqual(
      expect.arrayContaining([{ text: TEXT }, ...googleParts([PNG])]),
    );
    expect(events.at(-1).candidates[0].finishReason).toBe("STOP");
    expect(events.at(-1).usageMetadata).toEqual(GEMINI_USAGE);
    expect(providerFetch.mock.calls.map(([url]) => url)).toEqual([
      expect.stringMatching(/:generateContent$/),
    ]);
  });

  it("reads Ollama lines", async () => {
    const response = await send(OLLAMA_STREAMING, upstream, drawing);
    const ollamaReply = await transformToOllama(response, "m");
    const lines = (await ollamaReply.text())
      .trim()
      .split("\n")
      .map((line) => JSON.parse(line));

    expect(ollamaReply.headers.get("content-type")).toBe("application/x-ndjson");
    expect(lines.map(({ message }) => message.content).join("")).toBe(TEXT);
    expect(lines.flatMap(({ message }) => message.images ?? [])).toEqual([PNG.data]);
    expect(lines.at(-1)).toMatchObject({
      done: true,
      done_reason: "stop",
      prompt_eval_count: 100,
      eval_count: 12,
    });
  });

  it("reads chat chunks", async () => {
    const events = await streamedEvents(CHAT_STREAMING, upstream, drawing);

    expect(events.map(({ choices }) => choices[0].delta.content ?? "").join("")).toBe(
      DRAWING_AS_MARKDOWN,
    );
    expect(events.at(-1).choices[0].finish_reason).toBe("stop");
    expect(events.at(-1).usage).toMatchObject({ prompt_tokens: 100, completion_tokens: 12 });
  });

  it("reads Claude events", async () => {
    const events = await streamedEvents(CLAUDE_STREAMING, upstream, drawing);

    expect(events.map(({ delta }) => delta?.text ?? "").join("")).toBe(DRAWING_AS_MARKDOWN);
    expect(events.find(({ type }) => type === "message_delta")).toMatchObject({
      delta: { stop_reason: "end_turn" },
      usage: { input_tokens: 60, cache_read_input_tokens: 40, output_tokens: 12 },
    });
  });

  it("reads Responses events", async () => {
    const events = await streamedEvents(RESPONSES_STREAMING, upstream, drawing);
    const textDeltas = events.filter(({ type }) => type === "response.output_text.delta");

    expect(textDeltas.map(({ delta }) => delta).join("")).toBe(DRAWING_AS_MARKDOWN);
    expect(events.at(-1)).toMatchObject({
      type: "response.completed",
      response: { status: "completed", usage: { input_tokens: 100, output_tokens: 12 } },
    });
  });

  it.each(STREAMING_CLIENTS)("reads the provider's error when it speaks %s", async (_, client) => {
    const error = { code: 429, message: "invented failure" };
    const refused = await send(client, upstream, Response.json({ error }, { status: 400 }));

    expect(refused.status).toBe(400);
    expect((await refused.json()).error.message).toContain(error.message);

    const events = await readStream(client, upstream, { error });
    expect(client.errorIn(events)).toEqual(client.errorFor(error.message));
    expect(events.map(client.finishOf)).not.toContain(client.finishes.stop);
  });

  it.each(STREAMING_CLIENTS)(
    "reads that its prompt was blocked when it speaks %s",
    async (_, client) => {
      const events = await readStream(client, upstream, BLOCKED_PROMPT);

      expect(events.map(client.finishOf).filter(Boolean)).toEqual([client.finishes.blocked]);
    },
  );

  it.each([
    ["an Antigravity client", ANTIGRAVITY_STREAMING, {}],
    [
      "a client that asks for no stream",
      CHAT,
      { object: "chat.completion", created: expect.any(Number) },
    ],
  ])(
    "differs from %s, which gets a blocked prompt as the provider sent it",
    async (_, client, addedFields) => {
      const response = await send(client, upstream, BLOCKED_PROMPT);

      expect(await response.json()).toEqual({ ...BLOCKED_PROMPT, ...addedFields });
    },
  );

  it("gets a reply that holds only an image from a combo's first model", async () => {
    const imageAlone = wrappedGeminiBody({ images: [PNG], text: "", thinking: "" });
    const response = await handleComboChat({
      body: OLLAMA_STREAMING.request,
      models: ["first", "second"],
      handleSingleModel: () => send(OLLAMA_STREAMING, upstream, imageAlone),
      log,
      comboStrategy: "fallback",
    });

    expect(await response.text()).toContain(PNG.data);
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["an Antigravity client", ANTIGRAVITY_STREAMING],
    ["a client that asks for no stream", CHAT],
    [
      "a client that accepts only JSON",
      { ...CHAT, request: { messages: MESSAGES }, headers: { accept: "application/json" } },
    ],
    [
      "DeepSeek TUI without a stream field",
      {
        ...CHAT,
        request: { messages: MESSAGES },
        headers: { "user-agent": "deepseek-tui/1.0", accept: "text/event-stream" },
      },
    ],
  ])("differs from %s, which gets JSON", async (_, client) => {
    const response = await send(client, upstream, drawing);

    expect(response.headers.get("content-type")).toContain("application/json");
    expect(JSON.stringify(await response.json())).toContain(PNG.data);
  });
});
