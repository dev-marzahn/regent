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
const { getExecutor } = await import("../../open-sse/executors/index.js");
const { detectFormatByEndpoint } = await import("../../open-sse/translator/formats.js");
const { geminiChatReply, transformOpenAISSEToGeminiSSE } =
  await import("../../open-sse/translator/concerns/geminiReply.js");
const { transformToOllama } = await import("../../open-sse/utils/ollamaTransform.js");
const { withRedactedFailure } = await import("../../open-sse/handlers/chatCore/replyErrors.js");
const { redactorFor } = await import("../../open-sse/utils/maskSecrets.cjs");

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
const ANTIGRAVITY_PROVIDER = { provider: "antigravity", model: "gemini-3.1-pro-preview" };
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

  it("a named event that is itself the error fails the request, redacted", async () => {
    const event = `event: error\ndata: ${JSON.stringify({ type: "error", message: LEAKY })}\n\n`;
    const result = await send(CHAT, ALWAYS_STREAMING_PROVIDER, rawStream(event));

    expect(result).toMatchObject({ success: false, error: CLEAN });
    expect((await result.response.json()).error.message).toBe(CLEAN);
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

const streaming = (client, read = (response) => response.text()) => ({
  ...client,
  request: { ...client.request, stream: true },
  headers: {},
  read,
});
const STREAMING_CLIENTS = [
  ["chat", streaming(CHAT)],
  ["Claude", streaming(CLAUDE)],
  ["Responses", streaming(RESPONSES)],
  ["Gemini", streaming(GEMINI, (response) => transformOpenAISSEToGeminiSSE(response, "m").text())],
  ["Antigravity", streaming(ANTIGRAVITY)],
  [
    "Ollama",
    streaming(OLLAMA, async (response) => (await transformToOllama(response, "m")).text()),
  ],
];

function inTinyChunks(text, type = "text/event-stream") {
  const chunks = [...Buffer.from(text)].map((byte) => Uint8Array.of(byte));
  return new Response(ReadableStream.from(chunks), { headers: { "content-type": type } });
}

const sse = (event) => `data: ${JSON.stringify(event)}\n\n`;
const RESPONSES_ERROR = `event: response.failed\n${sse({
  type: "response.failed",
  response: { status: "failed", error: { code: "server_error", message: LEAKY } },
})}`;

const LONG = "x".repeat(155);

describe.each(STREAMING_CLIENTS)("a %s client that streams", (_, client) => {
  it("reads a converted error cut up by chunk borders with the keys redacted", async () => {
    const text = await ask(client, RESPONSES_PROVIDER, inTinyChunks(RESPONSES_ERROR));

    expectNoSecretIn(text);
    expect(text).toContain(CLEAN);
  });

  it.each([
    ["a text", "text/plain", `<b>${LEAKY}</b>`, CLEAN],
    ["an HTML page", "text/html", `<title>${LEAKY}</title>${"x".repeat(300)}`, CLEAN],
    ["a long title", "text/html", `<title>${LONG} ${API_KEY}</title>`, `${LONG} [RED`],
  ])("never sees the keys of %s sent instead of a stream", async (_, type, text, shown) => {
    const reply = new Response(text, { headers: { "content-type": type } });
    const { response } = await send(client, CHAT_PROVIDER, reply);
    const { error } = await response.json();

    expect(response.status).toBe(200);
    expect(error.message).toBe(`[200]: ${shown}`);
  });
});

describe.each([
  ["before", (data) => `event: error\n${data}\n\n`],
  ["after", (data) => `${data}\nevent: error\n\n`],
])("an error that only an event line %s its data marks", (_, eventWith) => {
  const answer = sse(textChunk("Authorization: Bearer abcdef123456"));

  it("reaches a streaming Responses client without the keys", async () => {
    const error = `data: ${JSON.stringify({ code: "server_error", message: LEAKY })}`;
    const reply = inTinyChunks(eventWith(error));
    const text = await ask(streaming(RESPONSES), RESPONSES_PROVIDER, reply);

    expectNoSecretIn(text);
    expect(text).toContain(CLEAN);
  });

  it.each([
    ["chat", CHAT, CHAT_PROVIDER],
    ["Claude", CLAUDE, CLAUDE_PROVIDER],
    ["Antigravity", ANTIGRAVITY, ANTIGRAVITY_PROVIDER],
  ])(
    "is passed on to a %s client without the keys, and the next event as it came",
    async (_, client, upstream) => {
      const error = `data: ${JSON.stringify({ message: LEAKY })}`;
      const reply = inTinyChunks(eventWith(error) + answer);
      const text = await ask(streaming(client), upstream, reply);

      expectNoSecretIn(text);
      expect(text).toContain(JSON.stringify({ message: CLEAN }));
      expect(text).toContain("Authorization: Bearer abcdef123456");
    },
  );

  it("is stored without the keys when a provider always streams", async () => {
    const event = (message) => eventWith(`data: ${JSON.stringify({ message })}`);
    await ask(CHAT, ALWAYS_STREAMING_PROVIDER, rawStream(answer + event(LEAKY)));

    expect(storedReplies()[0].providerResponse).toBe(answer + event(CLEAN));
  });
});

describe("a stream passed on as it is", () => {
  const chat = streaming(CHAT);

  it.each([
    ["Claude", CLAUDE, CLAUDE_PROVIDER, { type: "error", error: { message: LEAKY } }],
    ["Antigravity", ANTIGRAVITY, ANTIGRAVITY_PROVIDER, { error: { message: LEAKY, code: 400 } }],
  ])("has its error redacted for a %s client", async (_, client, upstream, error) => {
    const text = await ask(streaming(client), upstream, inTinyChunks(sse(error)));

    expectNoSecretIn(text);
    expect(text).toContain(CLEAN);
  });

  it.each([
    ["isn't JSON", `data: {"message":'${LEAKY}'}\n\n`],
    ["breaks off", `data: {"error":{"message":"${LEAKY}`],
    ["has no field name", `${JSON.stringify({ message: LEAKY })}\n`],
  ])("shows no key when its error %s", async (_, text) => {
    expectNoSecretIn(await ask(chat, CHAT_PROVIDER, inTinyChunks(text)));
    expectNoSecretIn(await ask(chat, CLAUDE_PROVIDER, inTinyChunks(text)));
  });

  it("keeps the rest of the error and its status", async () => {
    const error = { message: LEAKY, status: 403, key: "requests_per_minute" };
    const text = await ask(chat, CHAT_PROVIDER, inTinyChunks(sse({ error })));

    expect(text).toContain(sse({ error: { ...error, message: CLEAN } }));
  });

  it("reaches the client with the same bytes when it holds no error", async () => {
    const events = ["Bearer abcdef123456 key=xyz ", "grüße 🎉"].map(
      (text) =>
        `event: content_block_delta\ndata:  ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text } })}\r\n\r\n`,
    );
    const sent = `: hello\n\n${events.join("")}`;
    const text = await ask(streaming(CLAUDE), CLAUDE_PROVIDER, inTinyChunks(sent));

    expect(text.startsWith(sent)).toBe(true);
  });

  it("reports a connection that breaks off in the console redacted", async () => {
    const broken = new ReadableStream({
      pull: (controller) => controller.error(new Error(LEAKY)),
    });
    const headers = { "content-type": "text/event-stream" };
    const { response } = await send(chat, CHAT_PROVIDER, new Response(broken, { headers }));

    expectNoSecretIn(await response.text());
    expect(JSON.stringify(console.log.mock.calls)).toContain(CLEAN);
  });

  it("fails with a redacted reason when the connection's reason is only a text", async () => {
    const broken = new ReadableStream({ pull: (controller) => controller.error(LEAKY) });
    const redact = redactorFor({ apiKey: API_KEY, accessToken: ACCESS_TOKEN });

    await expect(withRedactedFailure(new Response(broken), redact).text()).rejects.toBe(CLEAN);
  });
});

describe("each event of a stream", () => {
  const decoder = new TextDecoder();
  const ANSWER = "Send Authorization: Bearer abcdef123456";

  it.each([
    ["chat", CHAT_PROVIDER, "text/event-stream", sse(textChunk(ANSWER))],
    [
      "Ollama",
      OLLAMA_PROVIDER,
      "application/x-ndjson",
      `${JSON.stringify({ message: { role: "assistant", content: ANSWER }, done: false })}\n`,
    ],
  ])("of a %s provider arrives as soon as it is sent", async (_, upstream, type, event) => {
    let provider;
    const body = new ReadableStream({ start: (controller) => (provider = controller) });
    provider.enqueue(new TextEncoder().encode(event));
    const reply = new Response(body, { headers: { "content-type": type } });
    const { response } = await send(streaming(CHAT), upstream, reply);
    const reader = response.body.getReader();

    let received = "";
    while (!received.includes(ANSWER)) received += decoder.decode((await reader.read()).value);

    expect(received).toContain(ANSWER);
    provider.close();
    while (!(await reader.read()).done);
  });

  it("stops at the provider when the client leaves", async () => {
    const cancel = vi.fn();
    const headers = { "content-type": "text/event-stream" };
    const reply = new Response(new ReadableStream({ cancel }), { headers });
    reply.clone = () => reply;
    const { response } = await send(streaming(CHAT), CHAT_PROVIDER, reply);
    await response.body.cancel("client left");

    await vi.waitFor(() => expect(cancel).toHaveBeenCalled());
  });
});

describe("an error that Regent writes into the answer's text", () => {
  const EXCHANGED = "invented-exchanged-token";
  const leakyWith = (...secrets) => ["denied", ...secrets].join(" ");
  const cleanWith = (...secrets) => ["denied", ...secrets.map(() => "[REDACTED]")].join(" ");
  const ndjson = (...events) => events.map((event) => `${JSON.stringify(event)}\n`).join("");
  const qoderFrame = (statusCodeValue, body) => sse({ statusCodeValue, body });
  const breaksOffAfter = (text, message) => {
    let sent = false;
    return new Response(
      new ReadableStream({
        pull(controller) {
          if (sent) controller.error(new Error(message));
          else controller.enqueue(Buffer.from(text));
          sent = true;
        },
      }),
    );
  };
  const answersWith = (reply) => async (url) => {
    if (/llm_tokens|jobToken/i.test(url)) return Response.json({ token: EXCHANGED });
    if (/userinfo/.test(url)) return Response.json({ id: "invented-user" });
    if (/githubcopilot\.com\/chat/.test(url))
      return Response.json(
        { error: { message: "The requested model is not supported" } },
        { status: 400 },
      );
    return /completions|agent_chat|responses|grok\.com|perplexity\.ai/.test(url)
      ? reply()
      : new Response("{}", { status: 500 });
  };

  async function askStreaming({ provider, model }, credentials, reply) {
    providerFetch.mockImplementation(answersWith(reply));
    vi.stubGlobal("fetch", providerFetch);
    const body = { model, messages: MESSAGES, stream: true };
    const { response } = await handleChatCore({
      body,
      modelInfo: { provider, model },
      credentials: { projectId: "invented-project", ...credentials },
      clientRawRequest: { endpoint: CHAT.endpoint, body, headers: {} },
      connectionId: "test-connection",
      sourceFormatOverride: detectFormatByEndpoint(CHAT.endpoint, body),
      log: { debug() {}, info() {}, warn: console.warn, error: console.error },
    });
    return response.text();
  }

  afterEach(() => {
    expect(everythingKept()).not.toContain(EXCHANGED);
    vi.unstubAllGlobals();
  });

  const GROK = { provider: "grok-web", model: "grok-4" };
  const PERPLEXITY = { provider: "perplexity-web", model: "pplx-auto" };
  const QODER = { provider: "qoder", model: "smodel" };
  const ZED = { provider: "zed", model: "claude-opus-5-5" };
  const GITHUB = { provider: "github", model: "gpt-5-codex" };
  const COOKIE = "invented-session-cookie";
  const zedAccount = {
    accessToken: ACCESS_TOKEN,
    providerSpecificData: { userId: "invented-user", organizationId: "invented-org" },
  };
  const responsesFailure = (message) => ({
    type: "response.failed",
    response: { status: "failed", error: { code: "server_error", message } },
  });

  it.each([
    [
      "Grok web's error",
      GROK,
      { apiKey: `sso=${COOKIE}` },
      [COOKIE],
      (message) => new Response(ndjson({ error: { message } })),
    ],
    [
      "Grok web's broken connection",
      GROK,
      { apiKey: COOKIE },
      [COOKIE],
      (message) => breaksOffAfter(ndjson({ result: {} }), message),
    ],
    [
      "Perplexity web's error",
      PERPLEXITY,
      { apiKey: COOKIE },
      [COOKIE],
      (message) => rawStream(sse({ error_code: "DENIED", error_message: message })),
    ],
    [
      "Perplexity web's broken connection",
      PERPLEXITY,
      { apiKey: COOKIE },
      [COOKIE],
      (message) => breaksOffAfter(sse({ blocks: [] }), message),
    ],
    [
      "Qoder's error after its answer began",
      QODER,
      { apiKey: "pt-invented-token" },
      ["pt-invented-token", EXCHANGED],
      (message) =>
        rawStream(qoderFrame(200, JSON.stringify(textChunk("Hel"))) + qoderFrame(500, message)),
    ],
    [
      "Zed's failed request",
      ZED,
      zedAccount,
      [ACCESS_TOKEN, EXCHANGED],
      (message) => new Response(ndjson({ status: { failed: { message } } })),
    ],
    [
      "an error event of an OpenAI model at Zed",
      { ...ZED, model: "gpt-5.5" },
      zedAccount,
      [ACCESS_TOKEN, EXCHANGED],
      (message) => new Response(ndjson({ event: responsesFailure(message) })),
    ],
    [
      "an error of GitHub's Responses endpoint",
      GITHUB,
      { copilotToken: ACCESS_TOKEN },
      [ACCESS_TOKEN],
      (message) => rawStream(sse(responsesFailure(message))),
    ],
  ])("%s has the credentials redacted", async (_, upstream, credentials, secrets, replyWith) => {
    const text = await askStreaming(upstream, credentials, () => replyWith(leakyWith(...secrets)));

    for (const secret of secrets) {
      expect(text).not.toContain(secret);
      expect(everythingKept()).not.toContain(secret);
    }
    expect(text).toContain(cleanWith(...secrets));
  });

  it.each([
    ["Grok web", GROK],
    ["Perplexity web", PERPLEXITY],
  ])("a failed connection to %s is logged without the cookie", async (_, upstream) => {
    const text = await askStreaming(upstream, { apiKey: COOKIE }, () => {
      throw new TypeError(leakyWith(COOKIE));
    });

    expect(text).toContain(cleanWith(COOKIE));
    expect(JSON.stringify(console.error.mock.calls)).toContain(
      `Fetch failed: ${cleanWith(COOKIE)}`,
    );
    expect(everythingKept()).not.toContain(COOKIE);
  });

  it("a refused token exchange at Qoder is logged without the token", async () => {
    const token = "pt-invented-refused";
    providerFetch.mockResolvedValue(new Response(leakyWith(token), { status: 401 }));
    await getExecutor(QODER.provider).execute({
      model: QODER.model,
      body: { messages: MESSAGES },
      stream: true,
      credentials: { apiKey: token },
      log: console,
    });

    expect(JSON.stringify(console.error.mock.calls)).toContain(cleanWith(token));
    expect(everythingKept()).not.toContain(token);
  });

  it("an unavailable model list at Zed is logged without the tokens", async () => {
    providerFetch.mockImplementation(async (url) =>
      /llm_tokens/.test(url)
        ? Response.json({ token: EXCHANGED })
        : new Response(leakyWith(ACCESS_TOKEN, EXCHANGED), { status: 500 }),
    );
    await getExecutor(ZED.provider).execute({
      model: ZED.model,
      body: { messages: MESSAGES },
      stream: true,
      credentials: zedAccount,
      log: console,
    });

    expect(JSON.stringify(console.warn.mock.calls)).toContain(cleanWith(ACCESS_TOKEN, EXCHANGED));
    expect(everythingKept()).not.toContain(ACCESS_TOKEN);
  });

  it("an overload at Codex is logged without the token", async () => {
    const error = (message) => ({
      type: "error",
      error: { code: "server_is_overloaded", message },
    });
    const codex = { provider: "codex", model: "gpt-5.5" };
    const account = { accessToken: ACCESS_TOKEN };
    await askStreaming(codex, account, () => rawStream(sse(error(leakyWith(ACCESS_TOKEN)))));

    expect(JSON.stringify(console.warn.mock.calls)).toContain(cleanWith(ACCESS_TOKEN));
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
