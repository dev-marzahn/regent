// @module-tag kind/slow
// @module-tag feature/translator
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from "vite-plus/test";
import * as db from "@/lib/db/index.js";
import { STREAM_STALL_TIMEOUT_MS } from "../../open-sse/config/runtimeConfig.js";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const {
  addAccounts,
  askAsChat,
  askAsGemini,
  askAsOllama,
  CHAT_MODEL,
  CLIENTS,
  COMBO,
  ENDS_NORMALLY,
  errorsIn,
  jsonObjectsIn,
  messagesOf,
  useCombo,
} = await import("./helpers/gatewayClients.js");

const ANSWER = "The gates open.";
const STORED_SECRET = "pt-invented-account-secret";
const EXCHANGED_TOKEN = "jt-invented-exchanged-token";
const LEAKING = `busy ${STORED_SECRET} ${EXCHANGED_TOKEN}`;
const REDACTED = "busy [REDACTED] [REDACTED]";
const MODEL_NAMES = Array.from({ length: 500 }, (_, index) => `gate-${index}`);

const data = (...events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
const lines = (...events) => events.map((event) => `${JSON.stringify(event)}\n`).join("");
const zedEvents = (...events) => lines(...events.map((event) => ({ event })));
const qoderFrame = (body, statusCodeValue = 200) => data({ statusCodeValue, body });
const chatChunk = (delta, finish_reason = null) => ({
  choices: [{ index: 0, delta, finish_reason }],
});
const qoderChunk = (...answer) => qoderFrame(JSON.stringify(chatChunk(...answer)));

const claudeOpening = {
  type: "message_start",
  message: { id: "msg_1", model: "m", usage: { input_tokens: 5 } },
};
const claudeText = [
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ANSWER } },
];
const claudeEnd = [
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
  { type: "message_stop" },
];
const claudeError = (message) => ({ type: "error", error: { type: "overloaded_error", message } });

const responsesOpening = { type: "response.created", response: { id: "resp_1" } };
const responsesText = { type: "response.output_text.delta", item_id: "msg_1", delta: ANSWER };
const responsesEnd = {
  type: "response.completed",
  response: { id: "resp_1", status: "completed", usage: { input_tokens: 5, output_tokens: 2 } },
};
const responsesError = (message) => ({ type: "error", code: "server_error", message });
const responsesFailed = (message) => ({
  type: "response.failed",
  response: { id: "resp_1", status: "failed", error: { code: "server_error", message } },
});

const geminiCandidate = (text, finishReason) => ({
  candidates: [{ content: { parts: [{ text }] }, finishReason }],
});

const stream = (body) => new Response(body, { headers: { "content-type": "text/event-stream" } });

function streamThen(text, afterText) {
  const chunks = text ? [new TextEncoder().encode(text)] : [];
  const body = new ReadableStream({
    pull(controller) {
      const chunk = chunks.shift();
      if (chunk) controller.enqueue(chunk);
      else return afterText(controller);
    },
  });
  return stream(body);
}
const brokenStream = (text, message) =>
  streamThen(text, (controller) => controller.error(new Error(message)));
const openStream = (text) => streamThen(text, () => new Promise(() => {}));
const silentUntilAborted = (text, signal) =>
  streamThen(
    text,
    () =>
      new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      }),
  );

const COPILOT_CLAUDE = {
  model: "github/claude",
  opening: data(claudeOpening),
  text: data(...claudeText),
  end: data(...claudeEnd),
};
const COPILOT_RESPONSES = {
  model: "github/gpt",
  opening: data(responsesOpening),
  text: data(responsesText),
  end: data(responsesEnd),
};
const ZED_CLAUDE = {
  model: "zed/claude",
  opening: zedEvents(claudeOpening),
  text: zedEvents(...claudeText),
  end: zedEvents(...claudeEnd) + lines({ status: "stream_ended" }),
};
const ZED_GEMINI = {
  model: "zed/gemini",
  opening: "",
  text: zedEvents(geminiCandidate(ANSWER)),
  end: zedEvents(geminiCandidate("", "STOP")) + lines({ status: "stream_ended" }),
};
const ZED_OPENAI = {
  model: "zed/gpt",
  opening: zedEvents(responsesOpening),
  text: zedEvents(responsesText),
  end: zedEvents(responsesEnd) + lines({ status: "stream_ended" }),
};
const ZED_XAI = {
  model: "zed/grok",
  opening: zedEvents(chatChunk({ role: "assistant" })),
  text: zedEvents(chatChunk({ content: ANSWER })),
  end: zedEvents(chatChunk({}, "stop")) + lines({ status: "stream_ended" }),
};
const GROK_WEB = {
  model: "grok-web/grok",
  opening: lines({ result: { response: { responseId: "r1" } } }),
  text: lines({ result: { response: { token: ANSWER } } }),
  end: "",
};
const PERPLEXITY_WEB = {
  model: "perplexity-web/pplx",
  opening: data({ backend_uuid: "uuid-1" }),
  text: data({ text: ANSWER }),
  end: data({ status: "COMPLETED" }),
};
const QODER = {
  model: "qoder/",
  opening: qoderChunk({ role: "assistant" }),
  text: qoderChunk({ content: ANSWER }),
  end: qoderChunk({}, "stop") + data({ statusCodeValue: 200, body: "[DONE]" }),
};

const reporting = (provider, errorWith) => ({
  ...provider,
  failAfter: (text, message) => stream(text + errorWith(message) + provider.end),
});
const breaking = (provider) => ({ ...provider, failAfter: brokenStream });

const CASES = [
  ["Copilot's Claude error", reporting(COPILOT_CLAUDE, (message) => data(claudeError(message)))],
  [
    "Copilot's response.failed",
    reporting(COPILOT_RESPONSES, (message) => data(responsesFailed(message))),
  ],
  [
    "Copilot's error event",
    reporting(COPILOT_RESPONSES, (message) => data(responsesError(message))),
  ],
  [
    "Copilot's error event before response.failed",
    reporting(COPILOT_RESPONSES, (message) =>
      data(responsesError(message), responsesFailed(message)),
    ),
  ],
  [
    "Copilot's error event without a message before response.failed",
    reporting(COPILOT_RESPONSES, (message) => data(responsesError(), responsesFailed(message))),
  ],
  [
    "Zed's error event without a message before response.failed",
    reporting(ZED_OPENAI, (message) => zedEvents(responsesError(), responsesFailed(message))),
  ],
  [
    "Zed's error event without a message before its failed status",
    reporting(
      ZED_OPENAI,
      (message) => zedEvents(responsesError()) + lines({ status: { failed: { message } } }),
    ),
  ],
  ["Zed's xAI error", reporting(ZED_XAI, (message) => zedEvents({ error: { message } }))],
  ["Zed's Claude error", reporting(ZED_CLAUDE, (message) => zedEvents(claudeError(message)))],
  [
    "Zed's Gemini error",
    reporting(ZED_GEMINI, (message) =>
      zedEvents({ error: { code: 503, message, status: "UNAVAILABLE" } }),
    ),
  ],
  [
    "Zed's response.failed",
    reporting(ZED_OPENAI, (message) => zedEvents(responsesFailed(message))),
  ],
  ["Zed's error event", reporting(ZED_OPENAI, (message) => zedEvents(responsesError(message)))],
  [
    "Zed's error event before its failed status",
    reporting(
      ZED_OPENAI,
      (message) =>
        zedEvents(responsesError(message)) + lines({ status: { failed: { message: "failed" } } }),
    ),
  ],
  [
    "Zed's failed status",
    reporting(ZED_CLAUDE, (message) =>
      lines({ status: { failed: { code: "upstream_http_error", message } } }),
    ),
  ],
  ["Grok Web's error", reporting(GROK_WEB, (message) => lines({ error: { code: 8, message } }))],
  ["Grok Web's broken connection", breaking(GROK_WEB)],
  [
    "Perplexity Web's error",
    reporting(PERPLEXITY_WEB, (message) =>
      data({ error_code: "RATE_LIMITED", error_message: message }),
    ),
  ],
  ["Perplexity Web's broken connection", breaking(PERPLEXITY_WEB)],
  ["Qoder's error status", reporting(QODER, (message) => qoderFrame(message, 500))],
  [
    "Qoder's error status with a JSON body",
    reporting(QODER, (message) => qoderFrame(JSON.stringify({ code: "500", message }), 500)),
  ],
  [
    "Qoder's error in a chunk",
    reporting(QODER, (message) => qoderFrame(JSON.stringify({ error: { message } }))),
  ],
  ["Qoder's broken connection", breaking(QODER)],
];

const json = (body, status) => Response.json(body, { status });
const FAKE_ENDPOINTS = [
  [
    "api.githubcopilot.com/chat/completions",
    () => json({ error: "not accessible via the /chat/completions endpoint" }, 400),
  ],
  ["cloud.zed.dev/client/llm_tokens", () => json({ token: EXCHANGED_TOKEN })],
  ["cloud.zed.dev/models", () => json({ models: [] })],
  ["/api/v1/jobToken/exchange", () => json({ token: EXCHANGED_TOKEN })],
  ["/api/v1/userinfo", () => json({ id: "user-1" })],
  ["/algo/api/v2/model/list", () => json({ chat: MODEL_NAMES.map((key) => ({ key })) })],
];
const COMPLETION_ENDPOINTS = [
  "api.githubcopilot.com/responses",
  "api.githubcopilot.com/v1/messages",
  "cloud.zed.dev/completions",
  "grok.com/rest/app-chat/conversations/new",
  "www.perplexity.ai/rest/sse/perplexity_ask",
  "agent_chat_generation",
  "provider.invalid/v1/chat/completions",
];

let completions = [];

async function answerAsProvider(url, { signal } = {}) {
  const address = String(url);
  const fake = FAKE_ENDPOINTS.find(([endpoint]) => address.includes(endpoint));
  if (fake) return fake[1]();
  const isCompletion = COMPLETION_ENDPOINTS.some((endpoint) => address.includes(endpoint));
  if (isCompletion && completions.length > 0) {
    const completion = completions.shift();
    return typeof completion === "function" ? completion(signal) : completion;
  }
  throw new Error(`Unexpected request to ${address}`);
}

let modelsAsked = 0;
const modelWithoutCooldown = ({ model }) => {
  const name = MODEL_NAMES[modelsAsked++];
  return model.endsWith("/") ? model + name : `${model}-${name}`;
};
const streamFor = async (ask, provider) => (await ask(modelWithoutCooldown(provider), true)).text();

beforeAll(async () => {
  await addAccounts();
  const account = { name: "first", authType: "oauth", accessToken: STORED_SECRET };
  const inAnHour = Math.floor(Date.now() / 1000) + 3600;
  await db.createProviderConnection({
    ...account,
    provider: "github",
    providerSpecificData: { copilotToken: EXCHANGED_TOKEN, copilotTokenExpiresAt: inAnHour },
  });
  await db.createProviderConnection({
    ...account,
    provider: "zed",
    providerSpecificData: { userId: "user-1", organizationId: "org-1" },
  });
  const keyAccount = { name: "first", authType: "apikey", apiKey: STORED_SECRET };
  await db.createProviderConnection({ ...keyAccount, provider: "qoder" });
  for (const provider of ["grok-web", "perplexity-web"]) {
    const secondSecret = { refreshToken: EXCHANGED_TOKEN };
    await db.createProviderConnection({ ...keyAccount, ...secondSecret, provider });
  }
});

beforeEach(() => {
  completions = [];
  providerFetch.mockReset().mockImplementation(answerAsProvider);
  vi.stubGlobal("fetch", vi.fn(answerAsProvider));
});

afterEach(() => vi.useRealTimers());

afterAll(async () => {
  await settleRequestBackgroundWork();
  vi.unstubAllGlobals();
});

describe.each(CASES)("%s", (_case, provider) => {
  it.each(CLIENTS)("before any answer is all a %s client gets", async (_client, ask) => {
    completions = [provider.failAfter(provider.opening, LEAKING)];

    const text = await streamFor(ask, provider);

    expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual([REDACTED]);
    expect(text.split("busy")).toHaveLength(2);
    expect(text).not.toMatch(ENDS_NORMALLY);
    expect(text).not.toContain(STORED_SECRET);
    expect(text).not.toContain(EXCHANGED_TOKEN);
  });

  it.each(CLIENTS)("follows the part of the answer a %s client got", async (_client, ask) => {
    completions = [provider.failAfter(provider.opening + provider.text, LEAKING)];

    const text = await streamFor(ask, provider);

    expect(text).toContain(ANSWER);
    expect(text.indexOf("busy")).toBeGreaterThan(text.lastIndexOf(ANSWER));
    expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual([REDACTED]);
    expect(text).not.toMatch(ENDS_NORMALLY);
  });

  it("makes a streaming combo try its next model", async () => {
    await useCombo(modelWithoutCooldown(provider), CHAT_MODEL);
    const next = { choices: [{ index: 0, delta: { content: "Next." }, finish_reason: "stop" }] };
    completions = [
      provider.failAfter(provider.opening, "busy"),
      stream(`${data(next)}data: [DONE]\n\n`),
    ];

    const text = await (await askAsChat(COMBO, true)).text();

    expect(text).toContain("Next.");
    expect(text).not.toContain("busy");
  });

  it.each([
    ["before any answer", provider.opening],
    ["after part of an answer", provider.opening + provider.text],
  ])("fails a whole reply %s", async (_position, before) => {
    completions = [provider.failAfter(before, LEAKING)];

    const response = await askAsChat(modelWithoutCooldown(provider), false);
    const body = await response.text();

    expect(response.ok).toBe(false);
    expect(JSON.parse(body).error.message).toContain(REDACTED);
    expect(body).not.toContain(ANSWER);
    expect(body).not.toContain(STORED_SECRET);
    expect(body).not.toContain(EXCHANGED_TOKEN);
  });
});

describe.each([
  ["Copilot's Claude models", COPILOT_CLAUDE],
  ["Copilot's /responses", COPILOT_RESPONSES],
  ["Zed's Claude models", ZED_CLAUDE],
  ["Zed's Gemini models", ZED_GEMINI],
  ["Zed's OpenAI models", ZED_OPENAI],
  [
    "Zed's OpenAI models with an empty event",
    { ...ZED_OPENAI, opening: zedEvents(null, responsesOpening) },
  ],
  ["Zed's xAI models", ZED_XAI],
  ["Grok Web", GROK_WEB],
  ["Perplexity Web", PERPLEXITY_WEB],
  ["Qoder", QODER],
])("a stream of %s without an error", (_provider, provider) => {
  it.each(CLIENTS)("reaches a %s client as a finished reply", async (_client, ask) => {
    completions = [stream(provider.opening + provider.text + provider.end)];

    const text = await streamFor(ask, provider);

    expect(text).toContain(ANSWER);
    expect(text).toMatch(ENDS_NORMALLY);
    expect(errorsIn(jsonObjectsIn(text))).toEqual([]);
  });
});

describe.each([
  ["Grok Web", GROK_WEB],
  ["Perplexity Web", PERPLEXITY_WEB],
  ["Qoder", QODER],
])("%s going silent in the middle of a reply", (_provider, provider) => {
  it.each(CLIENTS)("gives a %s client one stall error", async (_client, ask) => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    completions = [(signal) => silentUntilAborted(provider.opening + provider.text, signal)];

    const reply = streamFor(ask, provider);
    await vi.advanceTimersByTimeAsync(2 * STREAM_STALL_TIMEOUT_MS);
    const text = await reply;

    expect(text).toContain(ANSWER);
    expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual(["stream stall timeout"]);
    expect(text).not.toMatch(ENDS_NORMALLY);
  });
});

describe.each([
  ["breaks", (text) => brokenStream(text, "connection reset")],
  ["breaks without a newline", (text) => brokenStream(text.trimEnd(), "connection reset")],
  ["stays open", openStream],
])("a Qoder connection that %s after the last event", (_ending, streamOf) => {
  it.each(CLIENTS)("gives a %s client a finished reply", async (_client, ask) => {
    completions = [streamOf(QODER.opening + QODER.text + QODER.end)];

    const text = await streamFor(ask, QODER);

    expect(text).toContain(ANSWER);
    expect(text).toMatch(ENDS_NORMALLY);
    expect(errorsIn(jsonObjectsIn(text))).toEqual([]);
  });
});

it.each(CLIENTS)(
  "the answer in the same Qoder chunk as an error reaches a %s client before it",
  async (_client, ask) => {
    const chunk = { ...chatChunk({ content: ANSWER }, "stop"), error: { message: LEAKING } };
    completions = [stream(QODER.opening + qoderFrame(JSON.stringify(chunk)) + QODER.end)];

    const text = await streamFor(ask, QODER);

    expect(text).toContain(ANSWER);
    expect(text.indexOf("busy")).toBeGreaterThan(text.lastIndexOf(ANSWER));
    expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual([REDACTED]);
    expect(text).not.toMatch(ENDS_NORMALLY);
  },
);

describe.each([
  ["Copilot", COPILOT_RESPONSES, data],
  ["Zed", ZED_OPENAI, zedEvents],
])("%s's error without a code", (_provider, provider, eventsOf) => {
  const withoutCode = eventsOf({ type: "error", code: null, message: "busy" });

  it.each([
    ["the connection breaks", (text) => brokenStream(text, "connection reset"), withoutCode],
    ["the stream ends", stream, withoutCode],
    ["[DONE] follows", stream, `${withoutCode}data: [DONE]\n\n`],
    ["another event follows", stream, withoutCode + provider.text + provider.end],
  ])("reaches the client when %s", async (_ending, streamOf, events) => {
    completions = [streamOf(provider.opening + events)];

    const text = await streamFor(askAsOllama, provider);

    expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual(["busy"]);
    expect(text).not.toContain(ANSWER);
    expect(text).not.toMatch(ENDS_NORMALLY);
  });

  async function readerWaitingForError() {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    completions = [openStream(provider.opening + provider.text + withoutCode)];
    const { body } = await askAsOllama(modelWithoutCooldown(provider), true);
    const reader = body.getReader();
    await reader.read();
    return { body, reader };
  }

  it("reaches the client when the connection stays open", async () => {
    const { body, reader } = await readerWaitingForError();
    reader.releaseLock();
    const rest = Array.fromAsync(body.pipeThrough(new TextDecoderStream()));

    await vi.advanceTimersByTimeAsync(1000);

    const text = (await rest).join("");
    expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual(["busy"]);
    expect(text).not.toMatch(ENDS_NORMALLY);
  });

  it("does no harm when the client leaves before it is sent", async () => {
    const { reader } = await readerWaitingForError();
    await reader.cancel();

    await expect(vi.advanceTimersByTimeAsync(1000)).resolves.toBeDefined();
  });
});

it.each([
  ["Copilot", COPILOT_RESPONSES, data],
  ["Zed", ZED_OPENAI, zedEvents],
])("%s's context_length_exceeded has the status 400", async (_provider, provider, eventsOf) => {
  const error = { type: "error", code: "context_length_exceeded", message: "too long" };
  completions = [stream(eventsOf(error))];

  const events = jsonObjectsIn(await streamFor(askAsGemini, provider));

  expect(errorsIn(events)).toMatchObject([{ code: 400, message: "too long" }]);
});

describe.each([
  ["an error in Qoder's first event", () => stream(qoderFrame(LEAKING, 500))],
  ["a connection that breaks before Qoder's first event", () => brokenStream("", LEAKING)],
])("%s", (_failure, failedStream) => {
  it.each(CLIENTS)("fails a %s client's request without a secret", async (_client, ask) => {
    completions = [failedStream()];

    const response = await ask(modelWithoutCooldown(QODER), true);
    const body = await response.text();

    expect(response.ok).toBe(false);
    expect(body).toContain(REDACTED);
    expect(body).not.toContain(STORED_SECRET);
    expect(body).not.toContain(EXCHANGED_TOKEN);
  });
});
