import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
const saveRequestDetail = vi.fn(async () => {});
const appendRequestLog = vi.fn(async () => {});
vi.mock("@/lib/usageDb.js", async () => ({
  ...(await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
  saveRequestDetail: (...args) => saveRequestDetail(...args),
  appendRequestLog: (...args) => appendRequestLog(...args),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { detectFormatByEndpoint } = await import("../../open-sse/translator/formats.js");
const { geminiChatReply } = await import("../../open-sse/translator/concerns/geminiReply.js");
const { transformToOllama } = await import("../../open-sse/utils/ollamaTransform.js");

const API_KEY = "sk-invented";
const ACCESS_TOKEN = "invented-oauth-token";
const LEAKY = `bad key ${API_KEY}, token ${ACCESS_TOKEN}`;
const CLEAN = "bad key [REDACTED], token [REDACTED]";

const MESSAGES = [{ role: "user", content: "Hi" }];
const CHAT_REQUEST = { messages: MESSAGES, stream: false };
const readJson = (response) => response.json();

const CHAT = { endpoint: "/v1/chat/completions", request: CHAT_REQUEST, read: readJson };
const CLAUDE = {
  endpoint: "/v1/messages",
  request: { ...CHAT_REQUEST, max_tokens: 100 },
  read: readJson,
};
const RESPONSES = {
  endpoint: "/v1/responses",
  request: { input: "Hi", stream: false },
  read: readJson,
};
const GEMINI = {
  endpoint: "/v1beta/models/m:generateContent",
  request: CHAT_REQUEST,
  read: async (response) => geminiChatReply(await response.json(), "m"),
};
const ANTIGRAVITY = {
  endpoint: "/v1/chat/completions",
  headers: { accept: "application/json" },
  request: {
    userAgent: "antigravity",
    request: { contents: [{ role: "user", parts: [{ text: "Hi" }] }] },
  },
  read: readJson,
};
const OLLAMA = {
  endpoint: "/v1/api/chat",
  request: CHAT_REQUEST,
  read: async (response) => (await transformToOllama(response, "m")).json(),
};
const CLIENTS_THAT_READ_ERRORS_AS_JSON = [
  ["chat", CHAT],
  ["Claude", CLAUDE],
  ["Responses", RESPONSES],
  ["Gemini", GEMINI],
  ["Antigravity", ANTIGRAVITY],
];

const CHAT_PROVIDER = { provider: "openai-compatible-chat-invented", model: "m" };
const ALWAYS_STREAMING_PROVIDER = { provider: "api-airforce", model: "m" };
const RESPONSES_PROVIDER = { provider: "openai-compatible-responses-invented", model: "m" };
const GEMINI_PROVIDER = { provider: "gemini", model: "gemini-2.5-flash" };
const GEMINI_CLI_PROVIDER = { provider: "gemini-cli", model: "gemini-3.1-pro-preview" };
const CLAUDE_PROVIDER = { provider: "anthropic", model: "claude-opus-5-5" };
const OLLAMA_PROVIDER = { provider: "ollama", model: "gpt-oss:20b" };

const rawStream = (text) =>
  new Response(text, { headers: { "content-type": "text/event-stream" } });
const eventStream = (...events) =>
  rawStream(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""));

const textChunk = (content, extra) => ({
  id: "chatcmpl-1",
  model: "m",
  choices: [{ index: 0, delta: { content }, finish_reason: null, ...extra }],
});

async function send(client, { provider, model }, reply) {
  providerFetch.mockImplementation(async () =>
    reply instanceof Response ? reply.clone() : Response.json(reply),
  );
  const body = { ...structuredClone(client.request), model };
  return handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: API_KEY, accessToken: ACCESS_TOKEN, projectId: "invented-project" },
    clientRawRequest: { endpoint: client.endpoint, body, headers: client.headers ?? {} },
    connectionId: "test-connection",
    sourceFormatOverride: detectFormatByEndpoint(client.endpoint, body),
  });
}

const ask = async (client, upstream, reply) =>
  client.read((await send(client, upstream, reply)).response);

const storedReplies = () => saveRequestDetail.mock.calls.map(([detail]) => detail);

function everythingKept() {
  const printed = [console.log, console.warn, console.error].flatMap(({ mock }) => mock.calls);
  return JSON.stringify([storedReplies(), appendRequestLog.mock.calls, printed]);
}

function expectNoSecretIn(text) {
  expect(text).not.toContain(API_KEY);
  expect(text).not.toContain(ACCESS_TOKEN);
}

beforeEach(() => {
  providerFetch.mockReset();
  saveRequestDetail.mockClear();
  appendRequestLog.mockClear();
  for (const method of ["log", "warn", "error"])
    vi.spyOn(console, method).mockImplementation(() => {});
});

afterEach(() => {
  expectNoSecretIn(everythingKept());
  vi.restoreAllMocks();
});

describe.each(CLIENTS_THAT_READ_ERRORS_AS_JSON)(
  "a %s client that asked for a whole reply",
  (_, client) => {
    it.each([
      ["as a string", LEAKY, CLEAN],
      ["in its message", { message: LEAKY, code: 401 }, { message: CLEAN, code: 401 }],
      [
        "in a nested field",
        { message: "Denied", details: [{ metadata: { sent: LEAKY } }] },
        { message: "Denied", details: [{ metadata: { sent: CLEAN } }] },
      ],
      [
        "as a property name",
        { message: "Denied", keys: { [API_KEY]: "revoked" } },
        { message: "Denied", keys: { "[REDACTED]": "revoked" } },
      ],
      [
        "beside harmless fields named like credentials",
        { message: LEAKY, key: "requests_per_minute", details: { token: 512, auth: "oauth" } },
        { message: CLEAN, key: "requests_per_minute", details: { token: 512, auth: "oauth" } },
      ],
    ])("reads a JSON error with the account's keys %s redacted", async (_, error, redacted) => {
      expect((await ask(client, CHAT_PROVIDER, { error })).error).toEqual(redacted);
      expect(storedReplies()[0].providerResponse.error).toEqual(redacted);
    });

    it.each([
      ["sent unasked", CHAT_PROVIDER],
      ["of a provider that always streams", ALWAYS_STREAMING_PROVIDER],
    ])("reads the error of an event stream %s redacted, with its status", async (_, upstream) => {
      const failure = { error: { message: LEAKY, status: 403 } };
      const result = await send(client, upstream, eventStream(textChunk("Hel"), failure));

      expect(result).toMatchObject({ success: false, status: 403, error: CLEAN });
      expect((await client.read(result.response)).error.message).toBe(CLEAN);
    });

    it("reads the error of a failed Responses stream redacted", async () => {
      const failed = { type: "response.failed", response: { error: { message: LEAKY } } };
      const { error } = await ask(client, RESPONSES_PROVIDER, eventStream(failed));

      expect(error.message).toContain(CLEAN);
      expect(storedReplies()[0].response.error).toBe(CLEAN);
    });
  },
);

describe("an Ollama client that asked for a whole reply", () => {
  it.each([
    ["sent unasked", CHAT_PROVIDER],
    ["of a provider that always streams", ALWAYS_STREAMING_PROVIDER],
  ])("reads the error of an event stream %s redacted", async (_, upstream) => {
    const reply = eventStream({ error: { message: LEAKY } });

    expect(await ask(OLLAMA, upstream, reply)).toEqual({ error: CLEAN });
  });

  it("never sees the keys of a JSON error", async () => {
    const reply = await ask(OLLAMA, CHAT_PROVIDER, { error: { message: LEAKY } });

    expectNoSecretIn(JSON.stringify(reply));
    expect(storedReplies()[0].providerResponse.error.message).toBe(CLEAN);
  });
});

describe("where else a reply holds an error", () => {
  it.each([
    ["in a list", GEMINI_PROVIDER, (error) => [{ error }]],
    ["in a wrapped response", GEMINI_CLI_PROVIDER, (error) => ({ response: { error } })],
    [
      "in a choice",
      CHAT_PROVIDER,
      (error) => ({
        choices: [{ index: 0, message: { role: "assistant", content: "Hel" }, error }],
      }),
    ],
  ])("%s, the keys are redacted for the client and in storage", async (_, upstream, bodyWith) => {
    const reply = await ask(CHAT, upstream, bodyWith({ message: LEAKY }));

    expect(reply).toMatchObject(bodyWith({ message: CLEAN }));
    const storedJson = JSON.stringify(storedReplies()[0].providerResponse);
    expect(JSON.parse(storedJson)).toMatchObject(bodyWith({ message: CLEAN }));
  });

  it.each([
    ["Claude", CLAUDE_PROVIDER, { type: "error", error: { message: LEAKY } }],
    ["Ollama", OLLAMA_PROVIDER, { error: LEAKY }],
  ])("the error of a provider in %s's format is stored redacted", async (_, upstream, body) => {
    expectNoSecretIn(JSON.stringify(await ask(CHAT, upstream, body)));
    expect(JSON.stringify(storedReplies()[0].providerResponse)).toContain(CLEAN);
  });

  it("a JSON body that is itself the error is redacted for the client and in storage", async () => {
    const reply = await ask(CHAT, CHAT_PROVIDER, { type: "error", message: LEAKY });

    expect(reply).toMatchObject({ type: "error", message: CLEAN });
    expect(storedReplies()[0].providerResponse).toMatchObject({ type: "error", message: CLEAN });
  });

  it("an event that is itself the error is redacted in the stored stream", async () => {
    const event = (message) =>
      `event: error\ndata: ${JSON.stringify({ type: "error", message })}\n\n`;
    const reply = await ask(CHAT, ALWAYS_STREAMING_PROVIDER, rawStream(event(LEAKY)));

    expectNoSecretIn(JSON.stringify(reply));
    expect(storedReplies()[0].providerResponse).toBe(event(CLEAN));
  });

  it("the stored event stream of an answered request has its error and unreadable lines redacted", async () => {
    const answer = `data: ${JSON.stringify(textChunk("Hello"))}\r\n`;
    const failedChoice = textChunk("", { error: { message: LEAKY }, finish_reason: "error" });
    const reply = await ask(
      CHAT,
      ALWAYS_STREAMING_PROVIDER,
      rawStream(`${answer}\ndata: ${JSON.stringify(failedChoice)}\n\ndata: ${LEAKY}\n\n`),
    );

    expect(reply.choices[0].message.content).toBe("Hello");
    const stored = storedReplies()[0].providerResponse;
    expect(stored.startsWith(answer)).toBe(true);
    expect(stored.split(CLEAN)).toHaveLength(3);
  });

  it("a body that isn't JSON puts none of its text in the console", async () => {
    const reply = new Response(LEAKY, { headers: { "content-type": "application/json" } });

    expect(await ask(CHAT, CHAT_PROVIDER, reply)).toMatchObject({
      error: { message: `Invalid JSON response from ${CHAT_PROVIDER.provider}` },
    });
    expect(JSON.stringify(console.error.mock.calls)).not.toContain("bad key");
  });

  it.each([
    ["Chat Completions", ALWAYS_STREAMING_PROVIDER],
    ["Responses API", RESPONSES_PROVIDER],
  ])("a %s stream that breaks off is reported in the console redacted", async (label, upstream) => {
    const headers = { "content-type": "text/event-stream" };
    const broken = new ReadableStream({
      start: (controller) => controller.error(new Error(LEAKY)),
    });
    const { response } = await send(CHAT, upstream, new Response(broken, { headers }));

    expect(response.status).toBe(502);
    expect(console.error).toHaveBeenCalledWith(
      `[ChatCore] ${label} SSE→JSON failed:`,
      expect.stringContaining(CLEAN),
    );
  });
});

describe("a model's answer", () => {
  const ANSWER = "Send it as Authorization: Bearer abcdef123456 with key=xyz";

  it("stays as it came beside an error", async () => {
    const message = { role: "assistant", content: ANSWER };
    const body = { choices: [{ index: 0, message, finish_reason: "stop" }] };
    const reply = await ask(CHAT, CHAT_PROVIDER, { ...body, error: { message: LEAKY } });

    expect(reply).toMatchObject({ ...body, error: { message: CLEAN } });
  });

  it("stays as it came in a stream, for the client and in storage", async () => {
    const events = [textChunk(ANSWER), textChunk("", { finish_reason: "stop" })];
    const reply = await ask(CHAT, ALWAYS_STREAMING_PROVIDER, eventStream(...events));

    expect(reply.choices[0].message.content).toBe(ANSWER);
    expect(storedReplies()[0].providerResponse).toBe(await eventStream(...events).text());
  });
});

describe("a client that streams", () => {
  it("reads a provider's JSON error as an error event with the keys redacted", async () => {
    const client = { ...CHAT, request: { ...CHAT_REQUEST, stream: true } };
    const error = { message: LEAKY, code: 429 };
    const { response } = await send(client, CHAT_PROVIDER, { error });
    const [, event] = (await response.text()).match(/^data: (\{.+)$/m);

    expect(JSON.parse(event).error).toMatchObject({ message: CLEAN });
  });
});
