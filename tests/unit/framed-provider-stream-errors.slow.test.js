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
import { kiroFrame, kiroFrameFromEntries } from "./helpers/executorPruneKiroFrames.js";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
const recorded = vi.fn(async () => {});
vi.mock("@/lib/usageDb.js", async () => ({
  ...(await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
  saveRequestDetail: (...args) => recorded(...args),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChat } = await import("../../src/sse/handlers/chat.js");
const { CursorExecutor } = await import("../../open-sse/executors/cursor.js");
const { encodeField, wrapConnectRPCFrame } = await import("../../open-sse/utils/cursorProtobuf.js");
const {
  addAccounts,
  askAsChat,
  askAsClaude,
  CHAT_MODEL,
  CLIENTS,
  COMBO,
  ENDS_NORMALLY,
  errorsIn,
  jsonObjectsIn,
  messagesOf,
  post,
  useCombo,
} = await import("./helpers/gatewayClients.js");

const ANSWER = "The gates open.";
const NEXT_ANSWER = "The next gates open.";
const ACCESS_TOKEN = "invented-access-token";
const PROTOBUF_BYTES = 2;
const CONNECT_TRAILER = 2;

const json = (event) => JSON.stringify(event);
const eventLines = (...events) => events.map((event) => `data: ${json(event)}\n\n`).join("");

const kiroText = (content) => kiroFrame("assistantResponseEvent", { content });
const kiroStop = (stopReason) => kiroFrame("metadataEvent", { stopReason });
const kiroCall = () =>
  kiroFrame("toolUseEvent", {
    toolUseId: "call_1",
    name: "open_gate",
    input: '{"gate":2}',
    stop: true,
  });
const kiroException = (message) =>
  kiroFrameFromEntries(
    [
      [":message-type", "exception"],
      [":exception-type", "ThrottlingException"],
    ],
    { message },
  );
const kiroErrorHeaders = (message) =>
  kiroFrameFromEntries(
    [
      [":message-type", "error"],
      [":error-code", "InternalError"],
      [":error-message", message],
    ],
    {},
  );

const protobuf = (field, value) => Buffer.from(encodeField(field, PROTOBUF_BYTES, value));
const connectFrame = (payload) => Buffer.from(wrapConnectRPCFrame(payload));
function connectTrailer(body) {
  const frame = connectFrame(Buffer.from(json(body)));
  frame[0] = CONNECT_TRAILER;
  return frame;
}
const cursorText = (text) => connectFrame(protobuf(1, protobuf(1, protobuf(1, text))));
const cursorThinking = (text) => connectFrame(protobuf(1, protobuf(4, protobuf(1, text))));
const cursorTurnEnd = () => connectFrame(protobuf(1, protobuf(14, new Uint8Array())));
const cursorError = (message) => connectTrailer({ error: { code: "unavailable", message } });
const cursorImageReplyText = (text) => connectFrame(protobuf(2, protobuf(1, text)));

const line = (event) => `${json(event)}\n`;
const planText = (text) => ({
  event_type: "step.start",
  index: 0,
  step: { type: "model_output", content: [{ text }] },
});

const answersOverHttp = (...parts) => {
  const encoder = new TextEncoder();
  const chunks = parts.map((part) => (typeof part === "string" ? encoder.encode(part) : part));
  providerFetch.mockImplementationOnce(
    async () =>
      new Response(ReadableStream.from(chunks), {
        headers: { "content-type": "text/event-stream" },
      }),
  );
};

const openCursorStream = vi.spyOn(CursorExecutor.prototype, "openAgentHttp2Stream");
const askCursorChatService = vi.spyOn(CursorExecutor.prototype, "makeHttp2Request");
const refreshCursorToken = vi.spyOn(CursorExecutor.prototype, "refreshCredentials");

const answersOverHttp2 = (...frames) => {
  const unread = frames.values();
  openCursorStream.mockImplementationOnce(async () => ({
    responseHeaders: Promise.resolve({ ":status": 200 }),
    write() {},
    end() {},
    close() {},
    read: async () => unread.next(),
  }));
};

const PROVIDERS = [
  {
    name: "Kiro's exception",
    provider: "kiro",
    answers: answersOverHttp,
    text: kiroText,
    error: kiroException,
    finish: () => kiroStop("end_turn"),
  },
  {
    name: "Kiro's error in the headers of a frame",
    provider: "kiro",
    answers: answersOverHttp,
    text: kiroText,
    error: kiroErrorHeaders,
    finish: () => kiroStop("end_turn"),
  },
  {
    name: "Cursor's error trailer",
    provider: "cursor",
    answers: answersOverHttp2,
    text: cursorText,
    error: cursorError,
    finish: cursorTurnEnd,
  },
  {
    name: "CommandCode's error event",
    provider: "commandcode",
    answers: answersOverHttp,
    text: (text) => line({ type: "text-delta", text }),
    error: (message) =>
      line({ type: "error", error: { type: "rate_limit_error", message, statusCode: 429 } }),
    finish: () => line({ type: "finish", finishReason: "stop" }),
  },
  {
    name: "Google AI Ultra's error event",
    provider: "google-ai-plan",
    answers: answersOverHttp,
    text: (text) => eventLines(planText(text)),
    error: (message) =>
      eventLines({ event_type: "error", error: { code: "RESOURCE_EXHAUSTED", message } }),
    finish: () =>
      eventLines({ event_type: "interaction.completed", interaction: { status: "completed" } }),
  },
  {
    name: "Google AI Ultra's failed interaction",
    provider: "google-ai-plan",
    answers: answersOverHttp,
    text: (text) => eventLines(planText(text)),
    error: (message) =>
      eventLines({
        event_type: "interaction.completed",
        interaction: { status: "failed", error: { code: 503, message } },
      }),
    finish: () =>
      eventLines({ event_type: "interaction.completed", interaction: { status: "completed" } }),
  },
];

let modelsAsked = 0;
const modelWithoutCooldown = (provider) => `${provider}/gate-model-${++modelsAsked}`;

const expectOnlyError = (text, message) => {
  const messages = messagesOf(errorsIn(jsonObjectsIn(text)));
  expect(messages).toHaveLength(1);
  expect(messages[0]).toContain(message);
  expect(text).not.toMatch(ENDS_NORMALLY);
};

beforeAll(async () => {
  await addAccounts();
  for (const provider of ["kiro", "cursor", "commandcode", "google-ai-plan"]) {
    await db.createProviderConnection({
      provider,
      authType: "oauth",
      name: "first",
      accessToken: ACCESS_TOKEN,
      apiKey: ACCESS_TOKEN,
      expiresAt: "2999-01-01T00:00:00.000Z",
      providerSpecificData: { machineId: "a".repeat(64) },
    });
  }
});

beforeEach(() => {
  vi.stubGlobal("fetch", (...args) => providerFetch(...args));
  providerFetch.mockReset().mockRejectedValue(new Error("the test faked no answer"));
  openCursorStream.mockReset().mockRejectedValue(new Error("the test faked no answer"));
  askCursorChatService.mockReset().mockRejectedValue(new Error("the test faked no answer"));
  refreshCursorToken.mockReset().mockResolvedValue(null);
  recorded.mockClear();
});

afterAll(async () => {
  await settleRequestBackgroundWork();
  vi.unstubAllGlobals();
});

describe.each(PROVIDERS)("$name", ({ provider, answers, text, error, finish }) => {
  it.each(CLIENTS)("before any answer reaches a %s client once, redacted", async (_, ask) => {
    answers(error(`busy ${ACCESS_TOKEN}`));

    const reply = await (await ask(modelWithoutCooldown(provider), true)).text();

    expectOnlyError(reply, "busy [REDACTED]");
    expect(reply).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(recorded.mock.calls)).not.toContain(ACCESS_TOKEN);
  });

  it.each(CLIENTS)("after text reaches a %s client behind the text, redacted", async (_, ask) => {
    answers(text(ANSWER), error(`busy ${ACCESS_TOKEN}`));

    const reply = await (await ask(modelWithoutCooldown(provider), true)).text();

    expectOnlyError(reply, "busy [REDACTED]");
    expect(reply).toContain(ANSWER);
    expect(reply.indexOf("busy")).toBeGreaterThan(reply.lastIndexOf(ANSWER));
    expect(reply).not.toContain(ACCESS_TOKEN);
    expect(JSON.stringify(recorded.mock.calls)).not.toContain(ACCESS_TOKEN);
  });

  it.each(CLIENTS)("makes a combo try its next model for a %s client", async (_, ask) => {
    await useCombo(modelWithoutCooldown(provider), CHAT_MODEL);
    answers(error("busy"));
    answersOverHttp(
      eventLines({ choices: [{ index: 0, delta: { content: NEXT_ANSWER } }] }),
      eventLines({ choices: [{ index: 0, delta: {}, finish_reason: "stop" }] }),
    );

    const reply = await (await ask(COMBO, true)).text();

    expect(reply).toContain(NEXT_ANSWER);
    expect(reply).not.toContain("busy");
  });

  it.each([
    ["before any answer", []],
    ["after text", [text(ANSWER)]],
  ])("%s fails a whole reply with the provider's message, redacted", async (_, before) => {
    answers(...before, error(`busy ${ACCESS_TOKEN}`));

    const response = await askAsChat(modelWithoutCooldown(provider), false);
    const reply = await response.text();

    expect(response.ok).toBe(false);
    expect(JSON.parse(reply).error.message).toContain("busy [REDACTED]");
    expect(reply).not.toContain(ANSWER);
    expect(reply).not.toContain(ACCESS_TOKEN);
  });

  it.each(CLIENTS)("is absent from a finished reply for a %s client", async (_, ask) => {
    answers(text(ANSWER), finish());

    const reply = await (await ask(modelWithoutCooldown(provider), true)).text();

    expect(reply).toContain(ANSWER);
    expect(reply).toMatch(ENDS_NORMALLY);
    expect(errorsIn(jsonObjectsIn(reply))).toEqual([]);
  });
});

const ENDS_AS_TRUNCATED =
  /"finish_reason":"length"|"stop_reason":"max_tokens"|"finishReason":"MAX_TOKENS"|"done_reason":"length"|"reason":"max_output_tokens"/;

describe("Kiro's reply that ran out of tokens", () => {
  const cutOffFrame = () => kiroStop("max_tokens").slice(0, -3);

  describe.each([
    ["", () => []],
    [" and ends in a cut-off frame", () => [cutOffFrame()]],
  ])("%s", (_ending, trailing) => {
    it.each(CLIENTS)("keeps its text and closes as length for a %s client", async (_, ask) => {
      answersOverHttp(kiroText(ANSWER), kiroStop("max_tokens"), ...trailing());

      const reply = await (await ask(modelWithoutCooldown("kiro"), true)).text();

      expect(reply).toContain(ANSWER);
      expect(reply).toMatch(ENDS_AS_TRUNCATED);
      expect(errorsIn(jsonObjectsIn(reply))).toEqual([]);
    });
  });

  it.each(CLIENTS)(
    "keeps its complete tool call before a cut-off frame for a %s client",
    async (_, ask) => {
      answersOverHttp(kiroText(ANSWER), kiroCall(), kiroStop("max_tokens"), cutOffFrame());

      const reply = await (await ask(modelWithoutCooldown("kiro"), true)).text();

      expect(reply).toContain(ANSWER);
      expect(reply).toContain("open_gate");
      expect(reply).toMatch(ENDS_AS_TRUNCATED);
      expect(errorsIn(jsonObjectsIn(reply))).toEqual([]);
    },
  );

  it.each([
    ["cut-off", cutOffFrame],
    ["corrupt", () => kiroStop("max_tokens").fill(0, 8, 12)],
  ])("keeps its complete tool call before a %s frame in a whole reply", async (_, brokenFrame) => {
    answersOverHttp(kiroText(ANSWER), kiroCall(), kiroStop("max_tokens"), brokenFrame());

    const { choices } = await (await askAsChat(modelWithoutCooldown("kiro"), false)).json();

    expect(choices[0]).toMatchObject({
      message: {
        content: ANSWER,
        tool_calls: [{ function: { name: "open_gate", arguments: '{"gate":2}' } }],
      },
      finish_reason: "length",
    });
  });

  it("still ends in the exception Kiro sends after it", async () => {
    answersOverHttp(kiroText(ANSWER), kiroStop("max_tokens"), kiroException("busy"));

    const reply = await (await askAsChat(modelWithoutCooldown("kiro"), true)).text();

    expectOnlyError(reply, "busy");
    expect(reply).not.toMatch(ENDS_AS_TRUNCATED);
  });
});

it("Cursor's thinking before an error isn't sent as the answer", async () => {
  answersOverHttp2(cursorThinking("Which gate"), cursorError("busy"));

  const reply = await (await askAsChat(modelWithoutCooldown("cursor"), true)).text();

  expectOnlyError(reply, "busy");
  expect(reply).not.toContain("Which gate");
});

describe("Cursor's error code", () => {
  const trailer = (code) => connectTrailer({ error: { code, message: "busy" } });

  it.each([
    ["unauthenticated", 401, "authentication_error"],
    ["resource_exhausted", 429, "rate_limit_error"],
    ["unavailable", 503, "server_error"],
    ["unknown", 502, "server_error"],
  ])("%s counts as %i", async (code, status, type) => {
    refreshCursorToken.mockResolvedValue({ accessToken: ACCESS_TOKEN });
    for (const _request of ["stream", "whole reply", "whole reply after a token refresh"]) {
      answersOverHttp2(cursorText(ANSWER), trailer(code));
    }

    const stream = await (await askAsClaude(modelWithoutCooldown("cursor"), true)).text();
    const whole = await (await askAsChat(modelWithoutCooldown("cursor"), false)).json();

    expect(errorsIn(jsonObjectsIn(stream))).toMatchObject([{ type }]);
    expect(whole.error.message).toContain(`[${status}]`);
  });

  it("makes a whole reply come from the next account", async () => {
    const { id } = await db.createProviderConnection({
      provider: "cursor",
      authType: "oauth",
      name: "second",
      accessToken: "another-invented-token",
      expiresAt: "2999-01-01T00:00:00.000Z",
      providerSpecificData: { machineId: "b".repeat(64) },
    });
    answersOverHttp2(cursorText(ANSWER), trailer("resource_exhausted"));
    answersOverHttp2(cursorText(NEXT_ANSWER), cursorTurnEnd());

    const reply = await (await askAsChat(modelWithoutCooldown("cursor"), false)).json();
    await db.deleteProviderConnection(id);

    expect(reply.choices[0].message.content).toBe(NEXT_ANSWER);
  });
});

it.each([
  [
    "CommandCode",
    "commandcode",
    line({ type: "text-delta", text: ANSWER }),
    line({ type: "error", error: { error: { message: "busy" } } }),
  ],
  [
    "Google AI Ultra",
    "google-ai-plan",
    eventLines(planText(ANSWER)),
    eventLines({ event_type: "error", error: "busy" }),
  ],
  [
    "Google AI Ultra's failed interaction",
    "google-ai-plan",
    eventLines(planText(ANSWER)),
    eventLines({
      event_type: "interaction.completed",
      interaction: { status: "failed", error: "busy" },
    }),
  ],
])("%s keeps the message of an error in another shape", async (_, provider, text, error) => {
  answersOverHttp(text, error);
  answersOverHttp(text, error);

  const stream = await (await askAsChat(modelWithoutCooldown(provider), true)).text();
  const whole = await (await askAsChat(modelWithoutCooldown(provider), false)).json();

  expectOnlyError(stream, "busy");
  expect(whole.error.message).toContain("busy");
});

it("Google AI Ultra's cut-off tool call before an error isn't completed", async () => {
  const callStep = (index, name, args) =>
    eventLines(
      { event_type: "step.start", index, step: { type: "function_call", id: name, name } },
      { event_type: "step.delta", index, delta: { type: "arguments_delta", arguments: args } },
    );
  answersOverHttp(
    callStep(0, "open_gate", '{"gate":2}'),
    eventLines({ event_type: "step.stop", index: 0 }),
    callStep(1, "close_gate", '{"gate":'),
    eventLines({ event_type: "error", error: { message: "busy" } }),
  );

  const reply = await (await askAsChat(modelWithoutCooldown("google-ai-plan"), true)).text();

  expectOnlyError(reply, "busy");
  expect(reply).toContain("open_gate");
  expect(reply).not.toContain("close_gate");
});

describe("Cursor's error frame in a reply from its older chat service", () => {
  const messagesWithoutText = [{ role: "user", content: [{ type: "text", text: "" }] }];
  const askChatService = (model, stream) =>
    handleChat(post("/v1/chat/completions", { model, stream, messages: messagesWithoutText }));
  const cursorAnswers = (...frames) =>
    askCursorChatService.mockResolvedValueOnce({ status: 200, body: Buffer.concat(frames) });
  const errorFrame = () => connectFrame(Buffer.from(json({ error: { message: "busy" } })));

  it("follows the text in a stream", async () => {
    cursorAnswers(cursorImageReplyText(ANSWER), errorFrame());

    const reply = await (await askChatService("cursor/claude-4.5-sonnet", true)).text();

    expectOnlyError(reply, "busy");
    expect(reply.indexOf("busy")).toBeGreaterThan(reply.indexOf(ANSWER));
  });

  it("fails a whole reply", async () => {
    cursorAnswers(cursorImageReplyText(ANSWER), errorFrame());

    const response = await askChatService("cursor/claude-4.5-haiku", false);

    expect(response.ok).toBe(false);
    expect((await response.json()).error.message).toContain("busy");
  });
});

describe("Kiro's error in its Responses stream", () => {
  beforeEach(() => vi.stubEnv("KIRO_CREATE_RESPONSE", "always"));
  afterEach(() => vi.unstubAllEnvs());

  it.each([
    ["an error event", (error) => ({ type: "error", ...error })],
    ["an error event that wraps it", (error) => ({ type: "error", error })],
    ["response.failed", (error) => ({ type: "response.failed", response: { error } })],
  ])("in %s follows the text for a Claude client", async (_event, eventWith) => {
    answersOverHttp(
      eventLines(
        { type: "response.output_text.delta", delta: ANSWER },
        eventWith({ code: "server_is_overloaded", message: `busy ${ACCESS_TOKEN}` }),
      ),
    );

    const reply = await (await askAsClaude(modelWithoutCooldown("kiro"), true)).text();

    expect(messagesOf(errorsIn(jsonObjectsIn(reply)))).toEqual(["busy [REDACTED]"]);
    expect(reply).toContain(ANSWER);
    expect(reply).not.toMatch(ENDS_NORMALLY);
  });
});
