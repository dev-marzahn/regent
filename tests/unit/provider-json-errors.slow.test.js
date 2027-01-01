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

const { handleChat } = await import("../../src/sse/handlers/chat.js");
const {
  addAccounts,
  API_KEY,
  askAsAntigravity,
  askAsChat,
  askAsClaude,
  askAsGemini,
  askAsOllama,
  askAsResponses,
  CHAT_MODEL,
  CLAUDE_MODEL,
  CLIENTS,
  CLIENTS_WITH_REPLAYED_JSON,
  COMBO,
  CONTENTS,
  ENDS_NORMALLY,
  errorsIn,
  GEMINI_MODEL,
  jsonObjectsIn,
  messagesOf,
  OLLAMA_MODEL,
  post,
  RESPONSES_MODEL,
  useCombo,
} = await import("./helpers/gatewayClients.js");

const ANSWER = "The gates open.";

const claudeError = (message) => ({ type: "error", error: { type: "overloaded_error", message } });
const claudeMessage = (content) => ({
  id: "msg_1",
  type: "message",
  role: "assistant",
  model: "m",
  content,
  stop_reason: "end_turn",
  usage: { input_tokens: 5, output_tokens: 2 },
});
const chatCompletion = (content) => ({
  id: "chatcmpl-1",
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", content }, finish_reason: "stop" }],
});
const geminiChunk = (text, finishReason) => ({
  candidates: [{ content: { parts: [{ text }] }, ...(finishReason && { finishReason }) }],
});
const geminiAnswerInParts = [geminiChunk(ANSWER.slice(0, 5)), geminiChunk(ANSWER.slice(5), "STOP")];
const responsesOutput = [{ type: "message", content: [{ type: "output_text", text: ANSWER }] }];

const CLAUDE_AND_OLLAMA_ERRORS = [
  ["Claude's format", CLAUDE_MODEL, claudeError],
  ["Claude's format, as the whole body", CLAUDE_MODEL, (message) => ({ type: "error", message })],
  [
    "Claude's format, beside an empty message",
    CLAUDE_MODEL,
    (message) => ({ ...claudeMessage([]), error: { message } }),
  ],
  ["Ollama's format", OLLAMA_MODEL, (error) => ({ error })],
  [
    "Ollama's format, beside an empty message",
    OLLAMA_MODEL,
    (error) => ({ error, message: { role: "assistant", content: "" }, done: true }),
  ],
  [
    "Ollama's format, beside thinking without an answer",
    OLLAMA_MODEL,
    (error) => ({ error, message: { content: "", thinking: "hm" }, done: true }),
  ],
];

const NESTED_GEMINI_ERRORS = [
  ["Gemini's format, in a list", GEMINI_MODEL, (message) => [{ error: { message } }]],
  ["Gemini's format, wrapped", GEMINI_MODEL, (message) => ({ response: { error: { message } } })],
];

const OTHER_ERRORS = [
  ["the chat format", CHAT_MODEL, (message) => ({ error: { message } })],
  ["the chat format, with a type", CHAT_MODEL, claudeError],
  ["the Responses format", RESPONSES_MODEL, (message) => ({ error: { message } })],
  ["Gemini's format", GEMINI_MODEL, (message) => ({ error: { code: 503, message } })],
  ...NESTED_GEMINI_ERRORS,
];

const ndjson = (text) =>
  new Response(text, { headers: { "content-type": "application/x-ndjson" } });
const ollamaStream = (...lines) =>
  ndjson(lines.map((line) => `${JSON.stringify(line)}\n`).join(""));
const ollamaPart = { message: { role: "assistant", content: ANSWER }, done: false };
const ollamaEnd = { message: { role: "assistant", content: "" }, done: true, done_reason: "stop" };

const ERRORS_FOR_CLIENTS_WITH_REPLAYED_JSON = [
  [
    "Gemini's format, beside an empty reply",
    GEMINI_MODEL,
    (message) => ({
      candidates: [{ content: { parts: [{ text: "" }] }, finishReason: "STOP" }],
      error: { message },
    }),
  ],
  ["the chat format, in a list", CHAT_MODEL, (message) => [{ error: { message } }]],
  [
    "the chat format, beside an empty reply",
    CHAT_MODEL,
    (message) => ({ ...chatCompletion(""), error: { message } }),
  ],
  [
    "the Responses format, beside an empty reply",
    RESPONSES_MODEL,
    (message) => ({ object: "response", status: "failed", output: [], error: { message } }),
  ],
  ["an Ollama stream", OLLAMA_MODEL, (error) => ollamaStream({ error })],
  [
    "an Ollama stream's last line, without a line break",
    OLLAMA_MODEL,
    (error) => ndjson(JSON.stringify({ error, ...ollamaEnd })),
  ],
  [
    "an Ollama stream that goes on",
    OLLAMA_MODEL,
    (error) => ollamaStream({ error }, ollamaPart, ollamaEnd),
  ],
];

beforeAll(addAccounts);

afterAll(settleRequestBackgroundWork);

beforeEach(() => {
  providerFetch.mockReset();
  saveRequestDetail.mockClear();
});

const providerAnswers = (...bodies) => {
  for (const body of bodies) {
    const response = body instanceof Response ? body : Response.json(body);
    providerFetch.mockImplementationOnce(async () => response);
  }
};

describe.each(CLAUDE_AND_OLLAMA_ERRORS)(
  "an error with status 200 in %s",
  (_format, model, bodyWith) => {
    describe.each([
      ["a whole reply", false],
      ["a stream", true],
    ])("to a client that asked for %s", (_reply, stream) => {
      it.each(CLIENTS)("reaches a %s client without the account's key", async (_client, ask) => {
        providerAnswers(bodyWith(`busy ${API_KEY}`));

        const response = await ask(model, stream);
        const text = await response.text();
        const errors = errorsIn(jsonObjectsIn(text));

        expect(response.status).toBe(200);
        expect(messagesOf(errors)).toEqual(["busy [REDACTED]"]);
        expect(text).not.toMatch(ENDS_NORMALLY);
        await vi.waitFor(() => expect(saveRequestDetail).toHaveBeenCalled());
        const stored = JSON.stringify(saveRequestDetail.mock.calls);
        expect(stored).toContain("busy [REDACTED]");
        expect(stored).not.toContain(API_KEY);
      });
    });
  },
);

describe.each([...CLAUDE_AND_OLLAMA_ERRORS, ...OTHER_ERRORS])(
  "a combo whose first model reports an error in %s",
  (_format, model, bodyWith) => {
    beforeEach(() => useCombo(model, CHAT_MODEL));

    it.each([
      ["chat", askAsChat],
      ["Claude", askAsClaude],
      ["Ollama", askAsOllama],
    ])("gives a %s client that asked for a whole reply the next answer", async (_client, ask) => {
      providerAnswers(bodyWith("busy"), chatCompletion(ANSWER));

      const text = await (await ask(COMBO, false)).text();

      expect(text).toContain(ANSWER);
      expect(text).not.toContain("busy");
    });

    it.each([
      ["is empty", chatCompletion("")],
      ["is an error too", { error: { message: "also busy" } }],
    ])("gives the client that error when the next whole reply %s", async (_next, next) => {
      providerAnswers(bodyWith("busy"), next);

      const text = await (await askAsChat(COMBO, false)).text();

      expect(text).toContain('"busy"');
      expect(text).not.toMatch(ENDS_NORMALLY);
    });
  },
);

describe.each([
  ...CLAUDE_AND_OLLAMA_ERRORS,
  ...OTHER_ERRORS,
  ...ERRORS_FOR_CLIENTS_WITH_REPLAYED_JSON,
])("a combo whose first model reports an error in %s", (_format, model, answerWith) => {
  it.each(CLIENTS_WITH_REPLAYED_JSON)(
    "gives a %s client that asked for a stream the next answer",
    async (_client, ask) => {
      await useCombo(model, CHAT_MODEL);
      providerAnswers(answerWith("busy"), chatCompletion(ANSWER));

      const text = await (await ask(COMBO, true)).text();

      expect(text).toContain(ANSWER);
      expect(text).not.toContain("busy");
    },
  );
});

describe.each([...NESTED_GEMINI_ERRORS, ...ERRORS_FOR_CLIENTS_WITH_REPLAYED_JSON])(
  "an error with status 200 in %s",
  (_format, model, answerWith) => {
    it.each(CLIENTS_WITH_REPLAYED_JSON)(
      "reaches a %s client that streams, without the account's key",
      async (_client, ask) => {
        providerAnswers(answerWith(`busy ${API_KEY}`));

        const text = await (await ask(model, true)).text();
        const errors = errorsIn(jsonObjectsIn(text));

        expect(messagesOf(errors)).toEqual(["busy [REDACTED]"]);
        expect(text).not.toMatch(ENDS_NORMALLY);
        expect(text).not.toContain(ANSWER);
      },
    );
  },
);

describe("a client that streams but gets JSON", () => {
  const askWithGeminiBody = (model) =>
    handleChat(post("/v1/chat/completions", { model, contents: CONTENTS }));

  it.each([
    [
      "an Antigravity client, in its format",
      askAsAntigravity,
      { response: { candidates: [{ content: { parts: [{ text: ANSWER }] } }] } },
    ],
    [
      "a client with a Gemini body, as a chat completion",
      askWithGeminiBody,
      { object: "chat.completion", choices: [{ message: { content: ANSWER } }] },
    ],
  ])("reads a Gemini list, as %s", async (_client, ask, reply) => {
    providerAnswers([{ error: { message: `busy ${API_KEY}` } }], geminiAnswerInParts);

    const failed = await ask(GEMINI_MODEL, true);
    const answered = await ask(GEMINI_MODEL, true);

    expect(failed.headers.get("content-type")).toContain("application/json");
    expect(await failed.json()).toEqual([{ error: { message: "busy [REDACTED]" } }]);
    expect(answered.headers.get("content-type")).toContain("application/json");
    expect(await answered.json()).toMatchObject(reply);
  });
});

it.each(
  [
    ["Claude", askAsClaude],
    ["Responses", askAsResponses],
  ].flatMap(([client, ask]) => [
    [client, "an empty list", ask, "gemini/empty-list", []],
    [client, "a list of empty objects", ask, "gemini/empty-objects", [{}]],
    [client, "a list of chat completions", ask, "gates/listed-chat", [chatCompletion(ANSWER)]],
  ]),
)(
  "a %s client that streams gets no finished reply from %s",
  async (client, _, ask, model, body) => {
    providerAnswers(body);

    const response = await ask([model, client].join("-"), true);

    expect(providerFetch).toHaveBeenCalled();
    expect(response.ok).toBe(false);
    expect(await response.text()).toContain("Unreadable JSON response");
  },
);

describe("a client that streams keeps an answer", () => {
  const error = { message: "late" };
  const answer = geminiChunk(ANSWER, "STOP");

  describe.each([
    ["a wrapped body, beside an error", { response: { ...answer, error } }],
    ["a list", geminiAnswerInParts],
    ["a list, before an error", [...geminiAnswerInParts, { error }]],
    ["a list, in the same element as an error", [{ ...answer, error }]],
    [
      "a list of wrapped chunks, beside a wrapped error",
      [{ response: answer }, { response: { error } }],
    ],
  ])("in %s from Gemini", (_place, body) => {
    it.each(CLIENTS_WITH_REPLAYED_JSON)("as %s", async (_client, ask) => {
      providerAnswers(body);

      const text = await (await ask(GEMINI_MODEL, true)).text();

      expect(text).toContain(ANSWER);
      expect(text).toMatch(ENDS_NORMALLY);
      expect(text).not.toContain("late");
    });
  });

  const toolCall = { function: { name: "open_gate", arguments: { gate: 2 } } };
  const ollamaMessage = (message) => ({ message: { role: "assistant", ...message }, done: false });

  describe.each([
    ["text", ANSWER, [ollamaPart, { error: "late" }]],
    ["text in the same line", ANSWER, [{ ...ollamaPart, error: "late", done: true }]],
    ["thinking", "Which gate", [ollamaMessage({ thinking: "Which gate" }), { error: "late" }]],
    ["a tool call", "open_gate", [ollamaMessage({ tool_calls: [toolCall] }), { error: "late" }]],
  ])("of %s before an Ollama stream's error", (_part, part, lines) => {
    it.each(CLIENTS_WITH_REPLAYED_JSON)("as %s", async (_client, ask) => {
      providerAnswers(ollamaStream(...lines));

      const text = await (await ask(OLLAMA_MODEL, true)).text();

      expect(text.indexOf(part)).toBeGreaterThan(-1);
      expect(text.indexOf("late")).toBeGreaterThan(text.lastIndexOf(part));
      expect(text).not.toMatch(ENDS_NORMALLY);
    });
  });

  it.each([
    ["Gemini", askAsGemini],
    ["Ollama", askAsOllama],
  ])("but not a tool call whose arguments never came, as %s", async (_client, ask) => {
    const callChunk = (index, name, args) => ({
      choices: [
        { index: 0, delta: { tool_calls: [{ index, function: { name, arguments: args } }] } },
      ],
    });
    const events = [callChunk(0, "open_gate", "{}"), callChunk(1, "close_gate", ""), { error }];
    providerAnswers(
      new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
        headers: { "content-type": "text/event-stream" },
      }),
    );

    const text = await (await ask(CHAT_MODEL, true)).text();

    expect(text).toContain("open_gate");
    expect(text.indexOf("late")).toBeGreaterThan(text.lastIndexOf("open_gate"));
    expect(text).not.toContain("close_gate");
  });
});

describe("a combo returns a whole reply that holds an answer beside an error", () => {
  const error = { message: "late" };
  const openGate = { name: "open_gate", arguments: "{}" };
  const toolCall = { id: "call_1", type: "function", function: openGate };
  const candidates = [{ content: { parts: [{ text: ANSWER }] }, finishReason: "STOP" }];
  const claudeAnswer = claudeMessage([{ type: "text", text: ANSWER }]);

  it.each([
    ["chat text", CHAT_MODEL, { ...chatCompletion(ANSWER), error }, ANSWER],
    [
      "a tool call",
      CHAT_MODEL,
      { error, choices: [{ message: { content: null, tool_calls: [toolCall] } }] },
      "open_gate",
    ],
    ["Responses text", RESPONSES_MODEL, { output: responsesOutput, error }, ANSWER],
    ["Gemini text", GEMINI_MODEL, { candidates, error }, ANSWER],
    ["Claude text", CLAUDE_MODEL, { ...claudeAnswer, error }, ANSWER],
    ["Ollama text", OLLAMA_MODEL, { message: { content: ANSWER }, error: "late" }, ANSWER],
  ])("%s", async (_answer, model, body, answer) => {
    await useCombo(model, CHAT_MODEL);
    providerAnswers(body, chatCompletion("The next model answers."));

    expect(await (await askAsChat(COMBO, false)).text()).toContain(answer);
  });

  it.each([
    ["chat", askAsChat],
    ["Ollama", askAsOllama],
  ])("text in a delta, for a %s client", async (_client, ask) => {
    await useCombo(CHAT_MODEL, CHAT_MODEL);
    const choices = [{ index: 0, delta: { content: ANSWER }, finish_reason: "stop" }];
    providerAnswers({ choices, error }, chatCompletion("The next model answers."));

    expect(await (await ask(COMBO, false)).text()).toContain(ANSWER);
  });

  it("Antigravity text", async () => {
    await useCombo(CHAT_MODEL, CHAT_MODEL);
    providerAnswers({ response: { candidates, error } }, chatCompletion("The next model answers."));

    expect(await (await askAsAntigravity(COMBO, false)).text()).toContain(ANSWER);
  });
});

describe("a Claude reply without an error", () => {
  it.each([[null], [[]]])("with the content %j stays an empty message", async (content) => {
    providerAnswers(claudeMessage(content));

    const { choices } = await (await askAsChat(CLAUDE_MODEL, false)).json();

    expect(choices[0]).toMatchObject({ message: { content: "" }, finish_reason: "stop" });
  });
});

it.each([
  [CLAUDE_MODEL, { ...claudeMessage([{ type: "text", text: ANSWER }]), error: "late" }],
  [OLLAMA_MODEL, { message: { content: ANSWER }, done_reason: "stop", error: "late" }],
])("an answer from %s that also holds an error stays an answer", async (model, body) => {
  providerAnswers(body);

  const { choices } = await (await askAsChat(model, false)).json();

  expect(choices[0]).toMatchObject({ message: { content: ANSWER }, finish_reason: "stop" });
});

describe("a failed Responses body with status 200", () => {
  const failed = {
    object: "response",
    status: "failed",
    error: { code: "server_error", message: `busy ${API_KEY}` },
    output: [],
  };
  const error = { code: "server_error", message: "busy [REDACTED]" };

  it("gives a Claude client that asked for a whole reply its error", async () => {
    providerAnswers(failed);

    const reply = await (await askAsClaude(RESPONSES_MODEL, false)).json();

    expect(reply).toMatchObject({ type: "error", error });
  });

  it("reaches a Responses client that asked for a whole reply as it was sent", async () => {
    providerAnswers(failed);

    const reply = await (await askAsResponses(RESPONSES_MODEL, false)).json();

    expect(reply).toMatchObject({ ...failed, error });
  });
});

it("a Claude client keeps the request id of a Claude provider's error", async () => {
  const body = { ...claudeError("busy"), request_id: "req_1" };
  providerAnswers(body);

  expect(await (await askAsClaude(CLAUDE_MODEL, false)).json()).toMatchObject(body);
});

it.each([
  ["on its own", { error: { message: "busy" } }],
  ["that is the whole body", { type: "error", message: "busy" }],
  ["in a wrapped response", { response: { error: { message: "busy" } } }],
  ["in a list", [{ error: { message: "busy" } }]],
  ["beside an empty message", { ...chatCompletion(""), error: { message: "busy" } }],
  ["beside a reply it can't read", { error: { message: "busy" }, output: responsesOutput }],
])("a whole reply for an Ollama client keeps a chat provider's error %s", async (_, body) => {
  providerAnswers(body);

  expect(await (await askAsOllama(CHAT_MODEL, false)).json()).toEqual({ error: "busy" });
});
