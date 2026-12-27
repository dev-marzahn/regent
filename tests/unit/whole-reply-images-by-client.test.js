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
const RESPONSES_PROVIDER = { provider: "codex", model: "gpt-5.5" };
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
    credentials: { apiKey: "sk-invented", projectId: "invented-project" },
    clientRawRequest: { endpoint: client.endpoint, body, headers: client.headers ?? {} },
    connectionId: "test-connection",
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

it.each([
  [
    "it asks an always-streaming provider for a stream",
    ANTIGRAVITY_STREAMING,
    ALWAYS_STREAMING_PROVIDER,
  ],
  ["the provider streams the Responses format", ANTIGRAVITY, RESPONSES_PROVIDER],
])("an Antigravity client gets a stream when %s", async (_, client, upstream) => {
  const response = await send(client, upstream, chatStream(chatMessage(CONTENT)));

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
