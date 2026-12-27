import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { handleComboChat } = await import("../../open-sse/services/combo.js");
const { geminiChatReply, transformOpenAISSEToGeminiSSE } =
  await import("../../open-sse/translator/concerns/geminiReply.js");
const { transformToOllama } = await import("../../open-sse/utils/ollamaTransform.js");

const TEXT = "The gates open. ";
const REFUSAL = "I can't help with that.";
const REFUSAL_PIECES = ["I can't ", "help ", "with that."];

const CLAUDE = {
  sourceFormatOverride: "claude",
  endpoint: "/v1/messages",
  request: { max_tokens: 100, messages: [{ role: "user", content: "Open the gates" }] },
};
const RESPONSES = {
  sourceFormatOverride: "openai-responses",
  endpoint: "/v1/responses",
  request: { input: "Open the gates" },
};

const CHAT = {
  sourceFormatOverride: "openai",
  endpoint: "/v1/chat/completions",
  request: { messages: [{ role: "user", content: "Open the gates" }] },
};
const OLLAMA = { ...CHAT, endpoint: "/v1/api/chat", read: readOllamaReply };
const GEMINI = { ...CHAT, endpoint: "/v1beta/models/m", read: readGeminiReply };
const wanting = (stream, client) => ({ ...client, request: { ...client.request, stream } });

const CHAT_PROVIDER = { provider: "openai-compatible-chat-invented", model: "m" };
const RESPONSES_PROVIDER = { provider: "openai-compatible-responses-invented", model: "m" };

const eventStream = (events) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

const CHAT_USAGE = { prompt_tokens: 3, completion_tokens: 4, total_tokens: 7 };

const chatStream = (deltas, finishReason = "stop") =>
  eventStream([
    ...deltas.map((delta) => ({ id: "chatcmpl-1", model: "m", choices: [{ index: 0, delta }] })),
    {
      id: "chatcmpl-1",
      model: "m",
      choices: [{ index: 0, delta: {}, finish_reason: finishReason }],
      usage: CHAT_USAGE,
    },
  ]);

const chatDocument = (message) =>
  Response.json({
    id: "chatcmpl-1",
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: "stop" }],
    usage: CHAT_USAGE,
  });

const chatRefusal = REFUSAL_PIECES.map((refusal) => ({ refusal }));

const refusalPart = { type: "refusal", refusal: REFUSAL };
const textPart = (text) => expect.objectContaining({ type: "output_text", text });
const claudeText = (text) => ({ type: "text", text });

function responsesProviderStream(parts) {
  const events = parts.flatMap(({ kind, field, pieces, deltas = pieces }, content_index) => {
    const position = { item_id: "msg_1", output_index: 0, content_index };
    const part = { type: kind, [field]: pieces.join("") };
    const event = kind === "refusal" ? "response.refusal" : "response.output_text";
    return [
      { type: "response.content_part.added", ...position, part: { ...part, [field]: "" } },
      ...deltas.map((delta) => ({ type: `${event}.delta`, ...position, delta })),
      { type: `${event}.done`, ...position, [field]: pieces.join("") },
      { type: "response.content_part.done", ...position, part },
    ];
  });
  const content = parts.map(({ kind, field, pieces }) => ({
    type: kind,
    [field]: pieces.join(""),
  }));
  const item = { id: "msg_1", type: "message", role: "assistant", content };
  return eventStream([
    { type: "response.created", response: { id: "resp_1", status: "in_progress", output: [] } },
    { type: "response.output_item.added", output_index: 0, item: { ...item, content: [] } },
    ...events,
    { type: "response.output_item.done", output_index: 0, item },
    {
      type: "response.completed",
      response: {
        id: "resp_1",
        status: "completed",
        output: [item],
        usage: { input_tokens: 3, output_tokens: 4, total_tokens: 7 },
      },
    },
  ]);
}

const streamedText = { kind: "output_text", field: "text", pieces: [TEXT] };
const streamedRefusal = { kind: "refusal", field: "refusal", pieces: REFUSAL_PIECES };

async function send(client, { provider, model }, reply) {
  providerFetch.mockImplementationOnce(async () => reply);
  const body = { stream: true, ...structuredClone(client.request), model };
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-invented" },
    sourceFormatOverride: client.sourceFormatOverride,
    clientRawRequest: { endpoint: client.endpoint, body, headers: {} },
    connectionId: "test-connection",
  });
  return response;
}

const readEvents = async (response) =>
  [...(await response.text()).matchAll(/^data: (\{.+)$/gm)].map(([, data]) => JSON.parse(data));

const ask = async (client, upstream, reply) => readEvents(await send(client, upstream, reply));

const sendToCombo = (client, ...replies) =>
  handleComboChat({
    body: { stream: true, ...client.request },
    models: replies.map((_, index) => String(index)),
    handleSingleModel: (_body, index) => send(client, ...replies[index]),
    log: { info() {}, warn() {}, error() {}, debug() {} },
    comboStrategy: "fallback",
  });

const askCombo = async (...args) => readEvents(await sendToCombo(...args));

const isEventStream = ({ headers }) => headers.get("content-type").includes("text/event-stream");

async function readOllamaReply(response) {
  const reply = await (await transformToOllama(response, "m")).text();
  const lines = reply
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  const { done_reason: finish, prompt_eval_count, eval_count } = lines.at(-1);
  return {
    parts: lines.flatMap(({ message: { thinking, content, images = [], tool_calls = [] } }) => [
      ...(thinking ? [["thinking", thinking]] : []),
      ...(content ? [["text", content]] : []),
      ...images.map((data) => ["image", data]),
      ...tool_calls.map((call) => ["call", call.function.name]),
    ]),
    finish: finish.toUpperCase(),
    tokens: [prompt_eval_count, eval_count],
  };
}

function readGeminiPart({ text, thought, inlineData, functionCall }) {
  if (inlineData) return ["image", inlineData.data];
  if (functionCall) return ["call", functionCall.name];
  return [thought ? "thinking" : "text", text];
}

async function readGeminiReply(response) {
  const events = isEventStream(response)
    ? await readEvents(transformOpenAISSEToGeminiSSE(response, "m"))
    : [geminiChatReply(await response.json(), "m")];
  const { candidates, usageMetadata } = events.at(-1);
  return {
    parts: events
      .flatMap((event) => event.candidates[0].content.parts.map(readGeminiPart))
      .filter(([, value]) => value !== ""),
    finish: candidates[0].finishReason,
    tokens: [usageMetadata.promptTokenCount, usageMetadata.candidatesTokenCount],
  };
}

const DELTA_FIELDS = { text_delta: "text", thinking_delta: "thinking" };

function claudeReply(events) {
  const blocks = [];
  const open = new Set();
  for (const { type, index, content_block: block, delta } of events) {
    if (type === "content_block_start") {
      expect(index).toBe(blocks.length);
      expect(open).toEqual(new Set());
      blocks.push({ ...block });
      open.add(index);
    } else if (type === "content_block_delta") {
      expect(open).toContain(index);
      const field = DELTA_FIELDS[delta.type];
      if (field) blocks[index][field] += delta[field];
    } else if (type === "content_block_stop") {
      expect(open.delete(index)).toBe(true);
    }
  }
  const { delta, usage } = events.find(({ type }) => type === "message_delta");
  return { blocks, stopReason: delta.stop_reason, usage };
}

function responsesReply(events) {
  const { response } = events.find(({ type }) => type === "response.completed");
  const finished = events.filter(({ type }) => type === "response.output_item.done");
  expect(finished.map(({ item }) => item)).toEqual(response.output);
  return response;
}

const messageOf = (events) => responsesReply(events).output.find(({ type }) => type === "message");

const partEvents = (events) =>
  events
    .filter(({ content_index }) => content_index !== undefined)
    .map(({ type, content_index, delta, text, refusal, part }) => [
      type,
      content_index,
      delta ?? text ?? refusal ?? part.text ?? part.refusal,
    ]);

const chatPieces = (events) =>
  events
    .flatMap(({ choices }) => choices)
    .flatMap(({ delta }) => [
      ["content", delta.content],
      ["refusal", delta.refusal],
    ])
    .filter(([, piece]) => typeof piece === "string" && piece);

const chatRefusalPieces = REFUSAL_PIECES.map((piece) => ["refusal", piece]);

const refusalEvents = (index, pieces) => [
  ["response.content_part.added", index, ""],
  ...pieces.map((piece) => ["response.refusal.delta", index, piece]),
  ["response.refusal.done", index, REFUSAL],
  ["response.content_part.done", index, REFUSAL],
];

const textEvents = (index) => [
  ["response.content_part.added", index, ""],
  ["response.output_text.delta", index, TEXT],
  ["response.output_text.done", index, TEXT],
  ["response.content_part.done", index, TEXT],
];

beforeEach(() => providerFetch.mockReset());

describe("a refusal streamed by a chat-format provider", () => {
  it("reaches a Claude client as text, with the finish reason and token counts", async () => {
    expect(claudeReply(await ask(CLAUDE, CHAT_PROVIDER, chatStream(chatRefusal)))).toEqual({
      blocks: [claudeText(REFUSAL)],
      stopReason: "end_turn",
      usage: expect.objectContaining({ input_tokens: 3, output_tokens: 4 }),
    });
  });

  it("reaches a Responses client as a refusal part, with the format's own events", async () => {
    const events = await ask(RESPONSES, CHAT_PROVIDER, chatStream(chatRefusal));

    expect(partEvents(events)).toEqual(refusalEvents(0, REFUSAL_PIECES));
    expect(messageOf(events).content).toEqual([refusalPart]);
    expect(responsesReply(events).usage).toMatchObject({ input_tokens: 3, output_tokens: 4 });
  });

  it("reaches a chat client piece by piece, with the finish reason and token counts", async () => {
    const events = await ask(CHAT, CHAT_PROVIDER, chatStream(chatRefusal));

    expect(chatPieces(events)).toEqual(chatRefusalPieces);
    expect(events.at(-1)).toMatchObject({
      choices: [{ finish_reason: "stop" }],
      usage: { prompt_tokens: 3, completion_tokens: 4 },
    });
  });

  it.each([
    ["after the text", [{ content: TEXT }, ...chatRefusal], REFUSAL_PIECES],
    ["in the same piece as the text", [{ content: TEXT, refusal: REFUSAL }], [REFUSAL]],
  ])("stays apart from the text when it comes %s", async (_, deltas, pieces) => {
    const forClaude = await ask(CLAUDE, CHAT_PROVIDER, chatStream(deltas));
    const forResponses = await ask(RESPONSES, CHAT_PROVIDER, chatStream(deltas));
    const forChat = await ask(CHAT, CHAT_PROVIDER, chatStream(deltas));

    expect(chatPieces(forChat)).toEqual([
      ["content", TEXT],
      ...pieces.map((piece) => ["refusal", piece]),
    ]);
    expect(claudeReply(forClaude).blocks).toEqual([claudeText(TEXT), claudeText(REFUSAL)]);
    expect(partEvents(forResponses)).toEqual([...textEvents(0), ...refusalEvents(1, pieces)]);
    expect(responsesReply(forResponses).output).toHaveLength(1);
    expect(messageOf(forResponses).content).toEqual([textPart(TEXT), refusalPart]);
  });

  it("comes between the thinking and the tool calls around it", async () => {
    const call = { index: 0, id: "call-1", function: { name: "search", arguments: "{}" } };
    const deltas = [{ reasoning_content: "Hm." }, ...chatRefusal, { tool_calls: [call] }];
    const forClaude = await ask(CLAUDE, CHAT_PROVIDER, chatStream(deltas, "tool_calls"));
    const forResponses = await ask(RESPONSES, CHAT_PROVIDER, chatStream(deltas, "tool_calls"));

    expect(claudeReply(forClaude)).toMatchObject({
      blocks: [
        { type: "thinking", thinking: "Hm." },
        claudeText(REFUSAL),
        { type: "tool_use", name: "search" },
      ],
      stopReason: "tool_use",
    });
    expect(responsesReply(forResponses).output).toMatchObject([
      { type: "reasoning" },
      { type: "message", content: [refusalPart] },
      { type: "function_call", name: "search" },
    ]);
  });

  it.each([[null], [""], [7], [{ text: REFUSAL }], [[REFUSAL]]])(
    "adds nothing when it is %j",
    async (refusal) => {
      const deltas = [{ refusal }, { content: TEXT, refusal }, { refusal }];
      const forClaude = await ask(CLAUDE, CHAT_PROVIDER, chatStream(deltas));
      const forResponses = await ask(RESPONSES, CHAT_PROVIDER, chatStream(deltas));
      const forChat = await ask(CHAT, CHAT_PROVIDER, chatStream(deltas));

      expect(chatPieces(forChat)).toEqual([["content", TEXT]]);
      expect(claudeReply(forClaude).blocks).toEqual([claudeText(TEXT)]);
      expect(partEvents(forResponses)).toEqual(textEvents(0));
      expect(messageOf(forResponses).content).toEqual([textPart(TEXT)]);
    },
  );
});

describe("a refusal streamed by a Responses-format provider", () => {
  it.each([
    ["alone", [streamedRefusal], [claudeText(REFUSAL)]],
    ["after text", [streamedText, streamedRefusal], [claudeText(TEXT), claudeText(REFUSAL)]],
  ])("reaches a Claude client once when it comes %s", async (_, parts, blocks) => {
    const events = await ask(CLAUDE, RESPONSES_PROVIDER, responsesProviderStream(parts));

    expect(claudeReply(events)).toMatchObject({ blocks, stopReason: "end_turn" });
  });

  it.each([
    ["alone", [streamedRefusal], chatRefusalPieces],
    ["after text", [streamedText, streamedRefusal], [["content", TEXT], ...chatRefusalPieces]],
  ])("reaches a chat client once when it comes %s", async (_, parts, pieces) => {
    const events = await ask(CHAT, RESPONSES_PROVIDER, responsesProviderStream(parts));

    expect(chatPieces(events)).toEqual(pieces);
  });

  it.each([[null], [""], [{ text: REFUSAL }]])("adds nothing when it is %j", async (delta) => {
    const refusal = { kind: "refusal", field: "refusal", pieces: [delta] };
    const stream = responsesProviderStream([streamedText, refusal]);

    expect(claudeReply(await ask(CLAUDE, RESPONSES_PROVIDER, stream)).blocks).toEqual([
      claudeText(TEXT),
    ]);
  });
});

describe("a refusal in one JSON document sent to a streaming client", () => {
  it("reaches every client as a stream", async () => {
    const message = { content: TEXT, refusal: REFUSAL };
    const forClaude = await ask(CLAUDE, CHAT_PROVIDER, chatDocument(message));
    const forResponses = await ask(RESPONSES, CHAT_PROVIDER, chatDocument(message));
    const forChat = await ask(CHAT, CHAT_PROVIDER, chatDocument(message));

    expect(chatPieces(forChat)).toEqual([
      ["content", TEXT],
      ["refusal", REFUSAL],
    ]);
    expect(claudeReply(forClaude).blocks).toEqual([claudeText(TEXT), claudeText(REFUSAL)]);
    expect(partEvents(forResponses)).toEqual([...textEvents(0), ...refusalEvents(1, [REFUSAL])]);
    expect(messageOf(forResponses).content).toEqual([textPart(TEXT), refusalPart]);
  });

  it.each([[undefined], [null], [""], [{ text: REFUSAL }]])(
    "sends no refusal events when a Responses-format provider's refusal is %j",
    async (refusal) => {
      const content = [
        { type: "output_text", text: TEXT },
        { type: "refusal", refusal },
      ];
      const reply = Response.json({
        id: "resp_1",
        object: "response",
        status: "completed",
        output: [{ id: "msg_1", type: "message", role: "assistant", content }],
      });

      expect(partEvents(await ask(RESPONSES, RESPONSES_PROVIDER, reply))).toEqual(textEvents(0));
    },
  );
});

describe.each([
  ["Ollama", OLLAMA, [["text", TEXT + REFUSAL]]],
  [
    "Gemini",
    GEMINI,
    [
      ["text", TEXT],
      ["text", REFUSAL],
    ],
  ],
])("a refusal sent to a client of %s", (_, client, textThenRefusal) => {
  const refusalPieces = REFUSAL_PIECES.map((piece) => ["text", piece]);
  const finished = { finish: "STOP", tokens: [3, 4] };
  const image = "Zmlyc3QtaW1hZ2U=";
  const images = [{ type: "image_url", image_url: { url: `data:image/png;base64,${image}` } }];
  const tool_calls = [{ index: 0, id: "call-1", function: { name: "search", arguments: "{}" } }];

  const read = async (stream, reply) =>
    client.read(await send(wanting(stream, client), CHAT_PROVIDER, reply));

  it.each([
    ["alone", chatRefusal, refusalPieces],
    ["after the text", [{ content: TEXT }, ...chatRefusal], [["text", TEXT], ...refusalPieces]],
    ["in the same piece as the text", [{ content: TEXT, refusal: REFUSAL }], textThenRefusal],
  ])("arrives as text, streamed %s", async (_, deltas, parts) => {
    expect(await read(true, chatStream(deltas))).toEqual({ parts, ...finished });
  });

  it.each([
    ["alone", { content: null, refusal: REFUSAL }, [["text", REFUSAL]]],
    ["after the text", { content: TEXT, refusal: REFUSAL }, textThenRefusal],
  ])("arrives as text in a whole reply, %s", async (_, message, parts) => {
    expect(await read(false, chatDocument(message))).toEqual({ parts, ...finished });
  });

  it("leaves the thinking, images and tool calls around it complete", async () => {
    const answer = { content: TEXT, refusal: REFUSAL, images };
    const deltas = [{ reasoning_content: "Hm." }, answer, { tool_calls }];
    const around = [...textThenRefusal, ["image", image], ["call", "search"]];

    expect((await read(true, chatStream(deltas))).parts).toEqual([["thinking", "Hm."], ...around]);
    expect((await read(false, chatDocument({ ...answer, tool_calls }))).parts).toEqual(around);
  });

  it.each([[undefined], [null], [""], [7], [{ text: REFUSAL }], [[REFUSAL]]])(
    "adds nothing when it is %j",
    async (refusal) => {
      const expected = { parts: [["text", TEXT]], ...finished };
      const deltas = [{ refusal }, { content: TEXT, refusal }, { refusal }];

      expect(await read(true, chatStream(deltas))).toEqual(expected);
      expect(await read(false, chatDocument({ content: TEXT, refusal }))).toEqual(expected);
    },
  );

  it.each([
    ["streamed", true, () => chatStream(chatRefusal), refusalPieces],
    ["whole", false, () => chatDocument({ content: null, refusal: REFUSAL }), [["text", REFUSAL]]],
  ])("is kept by a combo when it is the only content of a %s reply", async (_, ...reply) => {
    const [stream, refusal, parts] = reply;
    const response = await sendToCombo(
      wanting(stream, client),
      [CHAT_PROVIDER, refusal()],
      [CHAT_PROVIDER, chatStream([{ content: TEXT }])],
    );

    expect(await client.read(response)).toEqual({ parts, ...finished });
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });
});

describe("a combo", () => {
  it.each([
    ["Claude", CLAUDE, CHAT_PROVIDER, () => chatStream(chatRefusal)],
    ["Claude", CLAUDE, RESPONSES_PROVIDER, () => responsesProviderStream([streamedRefusal])],
    ["Responses", RESPONSES, CHAT_PROVIDER, () => chatStream(chatRefusal)],
    ["Responses", RESPONSES, RESPONSES_PROVIDER, () => responsesProviderStream([streamedRefusal])],
    ["chat", CHAT, CHAT_PROVIDER, () => chatStream(chatRefusal)],
    ["chat", CHAT, CHAT_PROVIDER, () => chatDocument({ content: null, refusal: REFUSAL })],
    ["chat", CHAT, RESPONSES_PROVIDER, () => responsesProviderStream([streamedRefusal])],
  ])("keeps a streamed reply holding only a refusal: %s client", async (_, client, ...rest) => {
    const [upstream, refusal] = rest;
    const events = await askCombo(
      client,
      [upstream, refusal()],
      [CHAT_PROVIDER, chatStream([{ content: TEXT }])],
    );

    const pieces = events.map(({ choices, delta }) =>
      choices ? choices[0].delta.refusal : (delta?.text ?? delta),
    );
    expect(pieces.join("")).toContain(REFUSAL);
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });

  it.each([[undefined], [null], [""], [7], [{ text: REFUSAL }], [[REFUSAL]]])(
    "asks its next model for a chat client when the only content is a refusal of %j",
    async (refusal) => {
      const answer = [CHAT_PROVIDER, chatStream([{ content: TEXT }])];
      const events = await askCombo(
        CHAT,
        [CHAT_PROVIDER, chatStream([{ role: "assistant", refusal }])],
        [CHAT_PROVIDER, chatDocument({ content: null, refusal })],
        answer,
      );

      expect(chatPieces(events)).toEqual([["content", TEXT]]);
      expect(providerFetch).toHaveBeenCalledTimes(3);
    },
  );

  it("keeps a refusal that a Responses-format provider sends whole, without pieces", async () => {
    const wholeRefusal = { ...streamedRefusal, deltas: [] };
    const events = await askCombo(
      RESPONSES,
      [RESPONSES_PROVIDER, responsesProviderStream([wholeRefusal])],
      [CHAT_PROVIDER, chatStream([{ content: TEXT }])],
    );

    expect(partEvents(events)).toEqual(refusalEvents(0, []));
    expect(providerFetch).toHaveBeenCalledTimes(1);
  });
});
