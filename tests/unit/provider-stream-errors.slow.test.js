// @module-tag kind/slow
// @module-tag feature/translator
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
const saveRequestDetail = vi.fn(async () => {});
vi.mock("@/lib/usageDb.js", async () => ({
  ...(await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
  saveRequestDetail: (...args) => saveRequestDetail(...args),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const {
  addAccounts,
  API_KEY,
  askAsAntigravity,
  askAsChat,
  askAsClaude,
  askAsGemini,
  askAsResponses,
  CHAT_MODEL,
  CLAUDE_MODEL,
  CLIENTS,
  CLIENTS_WITH_REPLAYED_JSON,
  COMBO,
  ENDS_NORMALLY,
  errorsIn,
  GEMINI_MODEL,
  jsonObjectsIn,
  messagesOf,
  OLLAMA_MODEL,
  RESPONSES_MODEL,
  useCombo,
} = await import("./helpers/gatewayClients.js");

const ANSWER = "The gates open.";
const THOUGHT = "Which gate";
const ARGUMENTS = '{"gate":2}';
const TOKEN_COUNTS = { prompt_tokens: 5, completion_tokens: 3, total_tokens: 8 };
const ARGUMENTS_IN_ANY_FORMAT = /\\?"gate\\?":\s*2\}/g;

const eventStream = (text) =>
  new Response(text, { headers: { "content-type": "text/event-stream" } });
const data = (...events) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");
const named = (...events) => events.map((event) => `event: ${event.type}\n${data(event)}`).join("");

const chatChunk = (delta, finish_reason = null) => ({
  id: "chatcmpl-1",
  object: "chat.completion.chunk",
  model: "m",
  choices: [{ index: 0, delta, finish_reason }],
});
const chatCall = (index, name, args) =>
  chatChunk({ tool_calls: [{ index, id: `call_${name}`, function: { name, arguments: args } }] });
const geminiChunk = (part) => ({ candidates: [{ content: { parts: [part] } }] });
const claudeError = (message) =>
  named({ type: "error", error: { type: "overloaded_error", message } });
const geminiError = (message) => data({ error: { code: 503, message, status: "UNAVAILABLE" } });
const chatError = (message) => data({ error: { message } });
const responsesError = (message) => named({ type: "error", code: "server_error", message });
const responsesFailed = (message) =>
  named({
    type: "response.failed",
    response: { id: "resp_1", status: "failed", error: { code: "server_error", message } },
  });

const STREAMED_ERRORS = [
  ["Claude's error event", CLAUDE_MODEL, claudeError],
  ["Gemini's error", GEMINI_MODEL, geminiError],
  [
    "Gemini's error in a wrapped response",
    GEMINI_MODEL,
    (message) => data({ response: { error: { message } } }),
  ],
  [
    "Gemini's error beside an empty finished candidate",
    GEMINI_MODEL,
    (message) =>
      data({
        candidates: [{ content: { parts: [{ text: "" }] }, finishReason: "STOP" }],
        error: { message },
      }),
  ],
  ["a chat error", CHAT_MODEL, chatError],
  [
    "a chat event whose type is error",
    CHAT_MODEL,
    (message) => data({ type: "error", message, usage: { cost: 0.5 } }),
  ],
  ...[null, "stop", "error"].map((finishReason) => [
    `a chat error in a chunk with the finish reason ${finishReason}`,
    CHAT_MODEL,
    (message) => data({ ...chatChunk({}, finishReason), error: { message } }),
  ]),
  [
    "a chat error in a stream that goes on",
    CHAT_MODEL,
    (message) => chatError(message) + data(chatChunk({ content: ANSWER }, "stop")),
  ],
  ["the Responses error event", RESPONSES_MODEL, responsesError],
  [
    "the Responses error event with a nested error",
    RESPONSES_MODEL,
    (message) => named({ type: "error", error: { type: "server_error", message } }),
  ],
  [
    "a Responses error that only its event line names",
    RESPONSES_MODEL,
    (message) => `event: error\n${data({ code: "server_error", message })}`,
  ],
  ["response.failed", RESPONSES_MODEL, responsesFailed],
  [
    "the Responses error event before response.failed",
    RESPONSES_MODEL,
    (message) => responsesError(message) + responsesFailed(message),
  ],
  [
    "response.failed before the Responses error event",
    RESPONSES_MODEL,
    (message) => responsesFailed(message) + responsesError(message),
  ],
  [
    "a Responses error event without a message before response.failed",
    RESPONSES_MODEL,
    (message) => named({ type: "error", code: "server_error" }) + responsesFailed(message),
  ],
  [
    "a Responses error event before response.failed without an error",
    RESPONSES_MODEL,
    (message) =>
      responsesError(message) + named({ type: "response.failed", response: { status: "failed" } }),
  ],
];

const providerAnswers = (...texts) => {
  for (const text of texts) providerFetch.mockImplementationOnce(async () => eventStream(text));
};
const streamFor = async (ask, model) => (await ask(model, true)).text();

beforeAll(addAccounts);
afterAll(settleRequestBackgroundWork);
beforeEach(() => {
  providerFetch.mockReset();
  saveRequestDetail.mockClear();
});

describe.each(STREAMED_ERRORS)("%s as the only event", (_error, model, streamWith) => {
  describe.each([
    ["", (text) => text],
    [", without a line break at the end", (text) => text.trimEnd()],
  ])("in a stream%s", (_ending, endedAs) => {
    it.each(CLIENTS)("reaches a %s client once, without the account's key", async (_, ask) => {
      providerAnswers(endedAs(streamWith(`busy ${API_KEY}`)));

      const text = await streamFor(ask, model);

      expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual(["busy [REDACTED]"]);
      expect(text).not.toMatch(ENDS_NORMALLY);
      expect(text).not.toContain(ANSWER);
      expect(text).not.toContain(API_KEY);
      expect(JSON.stringify(saveRequestDetail.mock.calls)).not.toContain(API_KEY);
    });
  });

  it.each(CLIENTS)("makes a combo try its next model for a %s client", async (_, ask) => {
    await useCombo(model, CHAT_MODEL);
    providerAnswers(
      streamWith("busy"),
      data(chatChunk({ content: ANSWER }), chatChunk({}, "stop")) + "data: [DONE]\n\n",
    );

    const text = await streamFor(ask, COMBO);

    expect(text).toContain(ANSWER);
    expect(text).not.toContain("busy");
  });
});

const claudeBlock = (content_block, delta) =>
  named(
    { type: "message_start", message: { id: "msg_1", model: "m", usage: { input_tokens: 5 } } },
    { type: "content_block_start", index: 0, content_block },
    { type: "content_block_delta", index: 0, delta },
    { type: "content_block_stop", index: 0 },
  );
const functionCall = { type: "function_call", id: "fc_1", call_id: "call_1", name: "open_gate" };

const PARTS_BEFORE_AN_ERROR = [
  [
    "Claude",
    CLAUDE_MODEL,
    claudeError("late"),
    {
      text: claudeBlock({ type: "text", text: "" }, { type: "text_delta", text: ANSWER }),
      thinking: claudeBlock(
        { type: "thinking", thinking: "" },
        { type: "thinking_delta", thinking: THOUGHT },
      ),
      call: claudeBlock(
        { type: "tool_use", id: "toolu_1", name: "open_gate", input: {} },
        { type: "input_json_delta", partial_json: ARGUMENTS },
      ),
    },
  ],
  [
    "Gemini",
    GEMINI_MODEL,
    geminiError("late"),
    {
      text: data(geminiChunk({ text: ANSWER })),
      thinking: data(geminiChunk({ text: THOUGHT, thought: true })),
      call: data(geminiChunk({ functionCall: { name: "open_gate", args: { gate: 2 } } })),
    },
  ],
  [
    "chat",
    CHAT_MODEL,
    chatError("late"),
    {
      text: data(chatChunk({ content: ANSWER })),
      thinking: data(chatChunk({ reasoning_content: THOUGHT })),
      call: data(chatCall(0, "open_gate", ARGUMENTS)),
    },
  ],
  [
    "Responses",
    RESPONSES_MODEL,
    responsesError("late") + responsesFailed("late"),
    {
      text: named({ type: "response.output_text.delta", item_id: "msg_1", delta: ANSWER }),
      thinking: named({
        type: "response.reasoning_summary_text.delta",
        item_id: "rs_1",
        summary_index: 0,
        delta: THOUGHT,
      }),
      call: named(
        { type: "response.output_item.added", item: { ...functionCall, arguments: "" } },
        { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: ARGUMENTS },
      ),
    },
  ],
];

const lastIndexOf = (text, pattern) => [...text.matchAll(pattern)].at(-1)?.index ?? -1;

describe.each(PARTS_BEFORE_AN_ERROR)("%s's error after", (_provider, model, error, parts) => {
  it.each(
    CLIENTS.flatMap(([client, ask]) => [
      ["text", client, ask, parts.text, new RegExp(ANSWER, "g")],
      ["thinking", client, ask, parts.thinking, new RegExp(THOUGHT, "g")],
      ["a tool call", client, ask, parts.call, ARGUMENTS_IN_ANY_FORMAT],
    ]),
  )("%s leaves it in the stream of a %s client", async (_part, _client, ask, part, sent) => {
    providerAnswers(part + error);

    const text = await streamFor(ask, model);

    expect(lastIndexOf(text, sent)).toBeGreaterThan(-1);
    expect(text.indexOf("late")).toBeGreaterThan(lastIndexOf(text, sent));
    expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual(["late"]);
    expect(text).not.toMatch(ENDS_NORMALLY);
  });
});

const TOO_LONG = { code: "context_length_exceeded", message: "late" };
const OVERLOADED = { code: "server_is_overloaded", message: "late" };
const OUT_OF_QUOTA = { code: "insufficient_quota", message: "late" };

describe.each([
  ["response.failed", (error) => named({ type: "response.failed", response: { error } })],
  ["an error event", (error) => named({ ...error, type: "error" })],
  ["an error event that wraps it", (error) => named({ type: "error", error })],
])("a Responses provider's error in %s", (_event, streamWith) => {
  describe.each([
    ["first", ""],
    ["after text", named({ type: "response.output_text.delta", item_id: "1", delta: ANSWER })],
  ])("%s", (_position, answer) => {
    it.each([
      [TOO_LONG, 400, "invalid_request_error", "bad_request"],
      [OVERLOADED, 503, "server_error", "service_unavailable"],
      [OUT_OF_QUOTA, 429, "rate_limit_error", "rate_limit_exceeded"],
    ])("%o has the status %i for translated clients", async (error, status, type, code) => {
      const errorFor = async (ask) => {
        providerAnswers(answer + streamWith(error));
        return errorsIn(jsonObjectsIn(await streamFor(ask, RESPONSES_MODEL)));
      };

      expect(await errorFor(askAsGemini)).toMatchObject([{ code: status, message: "late" }]);
      expect(await errorFor(askAsChat)).toEqual([{ type, code, message: "late" }]);
      expect(await errorFor(askAsClaude)).toMatchObject([{ type, message: "late" }]);
    });

    it("reaches a Responses client as sent", async () => {
      providerAnswers(answer + streamWith(TOO_LONG));

      const [error] = errorsIn(jsonObjectsIn(await streamFor(askAsResponses, RESPONSES_MODEL)));

      expect(error).toMatchObject(TOO_LONG);
    });
  });
});

describe("a Responses provider's error event", () => {
  const wrapped = (error, beside) => ({ type: "error", ...beside, error });
  const SERVER_ERROR = { type: "server_error", message: "late" };
  const QUOTA_TYPE = { type: "insufficient_quota", message: "late" };

  it.each([
    ["the status 503 beside its error", 503, [wrapped(SERVER_ERROR, { status: 503 })]],
    ["the status 400 beside its error", 400, [wrapped(SERVER_ERROR, { status: 400 })]],
    [
      "a code beside its error",
      400,
      [wrapped({ message: "late" }, { code: "context_length_exceeded" })],
    ],
    [
      "an unknown code and a status beside its error",
      502,
      [wrapped({ code: "invented_code", message: "late" }, { status: 503 })],
    ],
    ["a second error event after it", 429, [wrapped(QUOTA_TYPE), wrapped({ message: "later" })]],
    [
      "an error event without a type before it",
      429,
      [{ type: "error", message: "late" }, wrapped(QUOTA_TYPE)],
    ],
  ])("with %s has the status %i for a Gemini client", async (_case, status, events) => {
    providerAnswers(named(...events));

    const reply = jsonObjectsIn(await streamFor(askAsGemini, RESPONSES_MODEL));

    expect(errorsIn(reply)).toMatchObject([{ code: status, message: "late" }]);
  });

  it("that wraps its error reaches a Responses client as sent", async () => {
    const event = wrapped(SERVER_ERROR, { status: 503 });
    providerAnswers(named(event));

    expect(jsonObjectsIn(await streamFor(askAsResponses, RESPONSES_MODEL))).toEqual([event]);
  });
});

it("a chat provider's insufficient_quota keeps the status 403 for a Gemini client", async () => {
  providerAnswers(data({ error: OUT_OF_QUOTA }));

  const events = jsonObjectsIn(await streamFor(askAsGemini, CHAT_MODEL));

  expect(errorsIn(events)).toMatchObject([{ code: 403 }]);
});

describe("a chat provider's error", () => {
  it.each(CLIENTS)("in the chunk of the last text leaves %s clients both", async (_, ask) => {
    providerAnswers(
      data({ ...chatChunk({ content: ANSWER }, "stop"), error: { message: "late" } }),
    );

    const text = await streamFor(ask, CHAT_MODEL);

    expect(text.split(ANSWER)).toHaveLength(2);
    expect(text.indexOf("late")).toBeGreaterThan(text.indexOf(ANSWER));
    expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual(["late"]);
    expect(text).not.toMatch(ENDS_NORMALLY);
  });

  describe.each([
    ["alone", {}],
    ["with token counts", { usage: TOKEN_COUNTS }],
    ["with token counts and an empty list of choices", { usage: TOKEN_COUNTS, choices: [] }],
  ])("%s, between the finish and the token counts,", (_besideError, besideError) => {
    const answerThenError = data(chatChunk({ content: ANSWER }), chatChunk({}, "stop"), {
      ...besideError,
      error: { message: "late" },
    });

    it.each(CLIENTS_WITH_REPLAYED_JSON)("gives %s clients no finish", async (_, ask) => {
      providerAnswers(answerThenError);

      const text = await streamFor(ask, CHAT_MODEL);

      expect(text).toContain(ANSWER);
      expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual(["late"]);
      expect(text).not.toMatch(ENDS_NORMALLY);
    });

    it("follows the finish an Antigravity client already got", async () => {
      providerAnswers(answerThenError);

      const events = jsonObjectsIn(await streamFor(askAsAntigravity, CHAT_MODEL));

      expect(events.at(-2).response.candidates[0].finishReason).toBe("STOP");
      expect(messagesOf(errorsIn(events))).toEqual(["late"]);
      expect(events.at(-1).error).toBeDefined();
    });
  });

  it.each(
    CLIENTS.flatMap(([client, ask]) => [
      [client, "text", ask, { content: ANSWER }],
      [client, "a role", ask, { role: "assistant" }],
    ]),
  )("gives %s clients no billing fields beside %s", async (_client, _part, ask, delta) => {
    const usage = { ...TOKEN_COUNTS, cost: 0.5, is_byok: true, cost_details: { upstream: 0.4 } };
    providerAnswers(data({ ...chatChunk(delta), usage, error: { message: "late" } }));

    const text = await streamFor(ask, CHAT_MODEL);

    expect(messagesOf(errorsIn(jsonObjectsIn(text)))).toEqual(["late"]);
    expect(text).not.toMatch(/cost|is_byok/);
  });

  it("carries the token counts once for a chat client", async () => {
    providerAnswers(
      data({
        ...chatChunk({ content: ANSWER }),
        usage: TOKEN_COUNTS,
        error: { message: "late" },
      }),
    );

    const events = jsonObjectsIn(await streamFor(askAsChat, CHAT_MODEL));

    expect(events.filter(({ usage }) => usage)).toHaveLength(1);
  });

  const cutOffCall =
    data(chatCall(0, "open_gate", ARGUMENTS), chatCall(1, "close_gate", '{"key":')) +
    chatError("late");

  it("completes only the whole call for a Claude client", async () => {
    providerAnswers(cutOffCall);

    const events = jsonObjectsIn(await streamFor(askAsClaude, CHAT_MODEL));

    const blockEnds = events.filter(({ type }) => /_(delta|stop)$/.test(type));
    expect(blockEnds).toEqual([
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "input_json_delta", partial_json: ARGUMENTS },
      },
      { type: "content_block_stop", index: 0 },
    ]);
  });

  it("completes only the whole call for a Responses client", async () => {
    providerAnswers(cutOffCall);

    const events = jsonObjectsIn(await streamFor(askAsResponses, CHAT_MODEL));

    const done = events.filter(({ type }) => type === "response.output_item.done");
    expect(done.map(({ item }) => item)).toMatchObject([
      { name: "open_gate", arguments: ARGUMENTS },
    ]);
  });

  it("leaves the cut-off call out for an Antigravity client", async () => {
    providerAnswers(cutOffCall);

    const [calls, ...rest] = jsonObjectsIn(await streamFor(askAsAntigravity, CHAT_MODEL));

    expect(calls.response.candidates[0].content.parts).toEqual([
      { functionCall: { name: "open_gate", args: { gate: 2 } } },
    ]);
    expect(messagesOf(errorsIn(rest))).toEqual(["late"]);
  });
});

it("a stream without an error ends its last line before [DONE] for a chat client", async () => {
  providerAnswers(data(chatChunk({ content: ANSWER }), chatChunk({}, "stop")).trimEnd());

  const text = await streamFor(askAsChat, CHAT_MODEL);

  expect(text).toMatch(/\}\n\ndata: \[DONE\]\n\n$/);
  expect(jsonObjectsIn(text).at(-1).choices[0].finish_reason).toBe("stop");
});

it("an Antigravity client keeps a tool call before an Ollama provider's error", async () => {
  const call = { function: { name: "open_gate", arguments: { gate: 2 } } };
  const lines = [{ message: { role: "assistant", tool_calls: [call] } }, { error: "late" }];
  providerFetch.mockResolvedValueOnce(
    new Response(lines.map((line) => `${JSON.stringify(line)}\n`).join(""), {
      headers: { "content-type": "application/x-ndjson" },
    }),
  );

  const text = await streamFor(askAsAntigravity, OLLAMA_MODEL);

  expect(text).toMatch(ARGUMENTS_IN_ANY_FORMAT);
  expect(text.indexOf("late")).toBeGreaterThan(lastIndexOf(text, ARGUMENTS_IN_ANY_FORMAT));
});

it.each(CLIENTS)(
  "a %s client gets no finished reply from an unexplained failure",
  async (_, ask) => {
    providerAnswers(
      named({ type: "response.failed", response: { status: "failed", error: null } }),
    );

    expect(await streamFor(ask, RESPONSES_MODEL)).not.toMatch(ENDS_NORMALLY);
  },
);
