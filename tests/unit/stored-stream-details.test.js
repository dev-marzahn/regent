import { afterAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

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
const { detectFormatByEndpoint } = await import("../../open-sse/translator/formats.js");
const { beginAttempt, getTrace, startTrace } = await import("@/lib/requestTrace.js");

const API_KEY = "invented-account-key";
const ACCESS_TOKEN = "invented-oauth-token";
const THOUGHT = "Which gate?";
const ANSWER = "The gates";
const EMPTY = "[Empty streaming response]";

const MESSAGES = [{ role: "user", content: "Open the gates" }];
const CHAT = { endpoint: "/v1/chat/completions", request: { messages: MESSAGES } };
const CLAUDE = { endpoint: "/v1/messages", request: { messages: MESSAGES, max_tokens: 100 } };
const RESPONSES = { endpoint: "/v1/responses", request: { input: "Open the gates" } };
const ANTIGRAVITY = {
  endpoint: "/v1/chat/completions",
  request: {
    userAgent: "antigravity",
    request: { contents: [{ role: "user", parts: [{ text: "Open the gates" }] }] },
  },
};

const data = (...events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
const lines = (...events) => events.map((event) => `${JSON.stringify(event)}\n`).join("");
const chatChunk = (delta, finish_reason = null) => ({
  id: "chatcmpl-1",
  object: "chat.completion.chunk",
  model: "m",
  choices: [{ index: 0, delta, finish_reason }],
});
const claudeDelta = (delta) => ({ type: "content_block_delta", index: 0, delta });
const geminiChunk = (part) => ({ candidates: [{ content: { parts: [part] } }] });
const responsesDelta = (part, delta) => ({ type: `response.${part}.delta`, item_id: "1", delta });

const CHAT_STREAM = {
  answer: data(chatChunk({ reasoning_content: THOUGHT }), chatChunk({ content: ANSWER })),
  ending: data(chatChunk({}, "stop")) + "data: [DONE]\n\n",
  errorWith: (message) => data({ error: { message, code: 429 } }),
  status: 429,
};
const CLAUDE_STREAM = {
  answer: data(
    { type: "message_start", message: { id: "msg_1", model: "m", usage: { input_tokens: 5 } } },
    claudeDelta({ type: "thinking_delta", thinking: THOUGHT }),
    claudeDelta({ type: "text_delta", text: ANSWER }),
  ),
  ending: data(
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 7 } },
    { type: "message_stop" },
  ),
  errorWith: (message) =>
    `event: error\n${data({ type: "error", error: { type: "rate_limit_error", message } })}`,
  status: 429,
};
const GEMINI_STREAM = {
  answer: data(geminiChunk({ text: THOUGHT, thought: true }), geminiChunk({ text: ANSWER })),
  ending: data({ candidates: [{ finishReason: "STOP" }] }),
  errorWith: (message) => data({ error: { code: 503, message, status: "UNAVAILABLE" } }),
  status: 503,
};
const WRAPPED_GEMINI_STREAM = {
  ...GEMINI_STREAM,
  answer: data(
    { response: geminiChunk({ text: THOUGHT, thought: true }) },
    { response: geminiChunk({ text: ANSWER }) },
  ),
  ending: data({ response: { candidates: [{ finishReason: "STOP" }] } }),
};
const OLLAMA_STREAM = {
  type: "application/x-ndjson",
  answer: lines({ message: { thinking: THOUGHT } }, { message: { content: ANSWER } }),
  ending: lines({ message: { content: "" }, done: true, done_reason: "stop" }),
  errorWith: (error) => lines({ error }),
  status: 502,
};
const RESPONSES_STREAM = {
  answer: data(
    responsesDelta("reasoning_summary_text", THOUGHT),
    responsesDelta("output_text", ANSWER),
  ),
  ending: data({ type: "response.completed", response: { status: "completed" } }),
  errorWith: (message) =>
    data({
      type: "response.failed",
      response: { status: "failed", error: { code: "rate_limit_exceeded", message } },
    }),
  status: 429,
};
const COMMANDCODE_STREAM = {
  type: "application/x-ndjson",
  answer: lines({ type: "reasoning-delta", text: THOUGHT }, { type: "text-delta", text: ANSWER }),
  ending: lines({ type: "finish", finishReason: "stop" }),
};

const CHAT_PROVIDER = { provider: "openai-compatible-chat-invented", model: "m" };
const CLAUDE_PROVIDER = { provider: "anthropic", model: "claude-opus-5-5" };
const GEMINI_PROVIDER = { provider: "gemini", model: "gemini-2.5-flash" };
const ANTIGRAVITY_PROVIDER = { provider: "antigravity", model: "gemini-3.1-pro-preview" };
const OLLAMA_PROVIDER = { provider: "ollama", model: "gpt-oss:20b" };
const RESPONSES_PROVIDER = { provider: "openai-compatible-responses-invented", model: "m" };
const COMMANDCODE_PROVIDER = { provider: "commandcode", model: "m" };
const REFRAMED_RESPONSES_PROVIDER = { provider: "perplexity-agent", model: "openai/gpt-5.5" };

const PATHS = [
  ["a chat stream passed on", CHAT, CHAT_PROVIDER, CHAT_STREAM],
  ["a chat stream translated", CLAUDE, CHAT_PROVIDER, CHAT_STREAM],
  ["a Claude stream passed on", CLAUDE, CLAUDE_PROVIDER, CLAUDE_STREAM],
  ["a Claude stream translated", CHAT, CLAUDE_PROVIDER, CLAUDE_STREAM],
  ["a Gemini stream passed on", ANTIGRAVITY, ANTIGRAVITY_PROVIDER, WRAPPED_GEMINI_STREAM],
  ["a Gemini stream translated", CHAT, GEMINI_PROVIDER, GEMINI_STREAM],
  ["an Ollama stream translated", CHAT, OLLAMA_PROVIDER, OLLAMA_STREAM],
  ["a Responses stream passed on", RESPONSES, RESPONSES_PROVIDER, RESPONSES_STREAM],
  ["a Responses stream reframed", RESPONSES, REFRAMED_RESPONSES_PROVIDER, RESPONSES_STREAM],
  ["a Responses stream translated", CHAT, RESPONSES_PROVIDER, RESPONSES_STREAM],
];

async function ask({ endpoint, request }, { provider, model }, { type, text }) {
  const headers = { "content-type": type ?? "text/event-stream" };
  providerFetch.mockImplementation(async () => new Response(text, { headers }));
  const trace = startTrace({ endpoint, requestedModel: model });
  const body = { ...structuredClone(request), model, stream: true };
  const { response } = await handleChatCore({
    traceAttempt: beginAttempt({ provider, model }, trace),
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: API_KEY, accessToken: ACCESS_TOKEN, projectId: "invented-project" },
    clientRawRequest: { endpoint, body, headers: {} },
    connectionId: "test-connection",
    sourceFormatOverride: detectFormatByEndpoint(endpoint, body),
  });
  return { response, attempt: () => getTrace(trace.id).attempts[0] };
}

const storedDetail = () => saveRequestDetail.mock.calls.at(-1)[0];

afterAll(settleRequestBackgroundWork);
beforeEach(() => {
  saveRequestDetail.mockClear();
  vi.spyOn(console, "log").mockImplementation(() => {});
});

describe.each(PATHS)("%s that ends in an error", (_path, client, upstream, stream) => {
  const { type, answer, errorWith, status } = stream;
  const text = errorWith(`busy ${API_KEY} ${ACCESS_TOKEN}`);
  const error = "busy [REDACTED] [REDACTED]";

  it.each([
    ["after part of the answer", answer + text, { content: ANSWER, thinking: THOUGHT }],
    ["at once", text, { content: EMPTY, thinking: null }],
    [
      "without a line break at its end",
      (answer + text).trimEnd(),
      { content: ANSWER, thinking: THOUGHT },
    ],
  ])("%s is stored as failed", async (_when, sent, partOfAnswer) => {
    const { response, attempt } = await ask(client, upstream, { type, text: sent });
    await response.text();

    expect(storedDetail()).toMatchObject({
      status: "error",
      response: { error, status, ...partOfAnswer, type: "streaming" },
    });
    expect(attempt()).toMatchObject({ status: "error", statusCode: status, error });
    expect(JSON.stringify([storedDetail(), attempt()])).not.toMatch(/invented-(account|oauth)/);
  });
});

const responsesFailed = (error) =>
  data({ type: "response.failed", response: { status: "failed", error } });
const responsesErrorEvent = (error) => data({ type: "error", error });

describe.each([
  ["passed on", RESPONSES, RESPONSES_PROVIDER],
  ["reframed", RESPONSES, REFRAMED_RESPONSES_PROVIDER],
  ["translated", CHAT, RESPONSES_PROVIDER],
])("the status of an error in a Responses stream %s", (_path, client, upstream) => {
  it.each([
    [400, { code: "context_length_exceeded" }],
    [503, { code: "server_is_overloaded" }],
    [429, { code: "insufficient_quota" }],
    [429, { type: "insufficient_quota" }],
    [400, { code: "model_not_found", status: 400 }],
    [502, { code: "invented_code" }],
  ])("is stored as %i for %o", async (status, reported) => {
    const error = { ...reported, message: "busy" };
    for (const text of [
      responsesFailed(error),
      RESPONSES_STREAM.answer + responsesErrorEvent(error),
    ]) {
      const { response, attempt } = await ask(client, upstream, { text });
      await response.text();

      expect(storedDetail()).toMatchObject({ status: "error", response: { status } });
      expect(attempt()).toMatchObject({ status: "error", statusCode: status });
    }
  });

  it.each([
    [503, { status: 503, error: { type: "server_error" } }],
    [400, { status: 400, error: { type: "server_error" } }],
    [400, { code: "context_length_exceeded", error: { message: "busy" } }],
    [502, { status: 503, error: { code: "invented_code" } }],
  ])("is stored as %i for an error event with %o", async (status, fields) => {
    const { response, attempt } = await ask(client, upstream, {
      text: data({ type: "error", ...fields }),
    });
    await response.text();

    expect(storedDetail()).toMatchObject({ status: "error", response: { status } });
    expect(attempt()).toMatchObject({ status: "error", statusCode: status });
  });
});

it("a chat provider's insufficient_quota is stored with status 403", async () => {
  const text = data({ error: { code: "insufficient_quota", message: "busy" } });
  const { response, attempt } = await ask(CLAUDE, CHAT_PROVIDER, { text });
  await response.text();

  expect(storedDetail().response.status).toBe(403);
  expect(attempt().statusCode).toBe(403);
});

it("a key in the answer before an error is not stored", async () => {
  const text = data(chatChunk({ content: `${ANSWER} ${API_KEY}` })) + CHAT_STREAM.errorWith("busy");
  const { response } = await ask(CHAT, CHAT_PROVIDER, { text });
  await response.text();

  expect(storedDetail().response.content).toBe(`${ANSWER} [REDACTED]`);
  expect(storedDetail().providerResponse).toBe(`${ANSWER} [REDACTED]`);
});

it("code in the answer and thinking before an error is stored as it came", async () => {
  const code = '<li key={item.id}> and {"key": "title", "token": "word"} and x token=5';
  const answer = data(chatChunk({ reasoning_content: code }), chatChunk({ content: code }));
  const { response } = await ask(CHAT, CHAT_PROVIDER, {
    text: answer + CHAT_STREAM.errorWith("busy token=5"),
  });
  await response.text();

  expect(storedDetail()).toMatchObject({
    providerResponse: code,
    response: { error: "busy token=[REDACTED]", content: code, thinking: code },
  });
});

it.each([
  [503, "Service temporarily unavailable"],
  [418, "Upstream error: 418"],
])("an error %i without a message is stored with a default one", async (code, error) => {
  const text = data({ error: { message: "", code } });
  const { response } = await ask(CHAT, CHAT_PROVIDER, { text });

  expect(await response.text()).not.toContain(error);
  expect(storedDetail().response).toMatchObject({ error, status: code });
});

it("the token counts a provider sent before its error are stored", async () => {
  const usage = { prompt_tokens: 522, completion_tokens: 15 };
  const text =
    CHAT_STREAM.answer + data({ ...chatChunk({}), usage }) + CHAT_STREAM.errorWith("busy");
  const { response } = await ask(CHAT, CHAT_PROVIDER, { text });
  await response.text();

  expect(storedDetail()).toMatchObject({ status: "error", tokens: usage });
});

it("token counts are estimated when the provider sent none before its error", async () => {
  const text = CHAT_STREAM.answer + CHAT_STREAM.errorWith("busy");
  const { response } = await ask(CHAT, CHAT_PROVIDER, { text });
  await response.text();

  const { status, tokens } = storedDetail();
  expect(status).toBe("error");
  expect(tokens.estimated).toBe(true);
  expect(tokens.prompt_tokens).toBeGreaterThan(0);
  expect(tokens.completion_tokens).toBeGreaterThan(0);
});

const WHOLE_ANSWER = { content: ANSWER, thinking: THOUGHT, type: "streaming" };

async function readUntilAnswer(reader) {
  const decoder = new TextDecoder();
  let received = "";
  while (!received.includes(ANSWER)) {
    const { value, done } = await reader.read();
    if (done) throw new Error(`The stream ended without the answer: ${received}`);
    received += decoder.decode(value, { stream: true });
  }
}

describe.each([
  ...PATHS,
  ["a CommandCode stream translated", CHAT, COMMANDCODE_PROVIDER, COMMANDCODE_STREAM],
])("%s without an error", (_path, client, upstream, { type, answer, ending }) => {
  it("is stored with its answer when it ends", async () => {
    const { response, attempt } = await ask(client, upstream, { type, text: answer + ending });
    await response.text();

    expect(storedDetail()).toMatchObject({ status: "success", providerResponse: ANSWER });
    expect(storedDetail().response).toEqual(WHOLE_ANSWER);
    expect(attempt()).toMatchObject({ status: "ok", statusCode: 200 });
  });

  it("is stored with what had arrived when the client cancels it", async () => {
    const unfinished = new ReadableStream({
      start: (controller) => controller.enqueue(new TextEncoder().encode(answer)),
    });
    const { response } = await ask(client, upstream, { type, text: unfinished });
    const reader = response.body.getReader();
    await readUntilAnswer(reader);
    await reader.cancel();

    await vi.waitFor(() => expect(storedDetail().response).toEqual(WHOLE_ANSWER));
    expect(storedDetail().status).toBe("success");
  });
});

it.each([
  ["an Ollama stream translated", CHAT, OLLAMA_PROVIDER, OLLAMA_STREAM],
  ["a Responses stream translated", CHAT, RESPONSES_PROVIDER, RESPONSES_STREAM],
  [
    "a Claude stream passed on",
    CLAUDE,
    CLAUDE_PROVIDER,
    {
      answer: data(claudeDelta({ type: "text_delta", text: ANSWER })),
      ending: data({ type: "message_stop" }),
    },
  ],
])("%s gets no estimate from its stored text", async (_path, client, upstream, stream) => {
  const { type, answer, ending } = stream;
  const { response } = await ask(client, upstream, { type, text: answer + ending });

  expect(await response.text()).not.toMatch(/_tokens":[1-9]/);
  expect(storedDetail()).toMatchObject({
    providerResponse: ANSWER,
    tokens: { prompt_tokens: 0, completion_tokens: 0 },
  });
});

it("a stream with only a tool call is stored as empty", async () => {
  const call = { type: "function_call", id: "1", call_id: "call_1", name: "open", arguments: "" };
  const text =
    data(
      { type: "response.output_item.added", item: call },
      responsesDelta("function_call_arguments", '{"gate":1}'),
    ) + RESPONSES_STREAM.ending;
  const { response } = await ask(RESPONSES, RESPONSES_PROVIDER, { text });
  await response.text();

  expect(storedDetail()).toMatchObject({
    status: "success",
    response: { content: EMPTY, thinking: null },
  });
});
