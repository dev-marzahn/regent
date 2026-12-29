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

const db = await import("@/lib/db/index.js");
const { handleChat } = await import("../../src/sse/handlers/chat.js");
const geminiRoute = await import("../../src/app/api/v1beta/models/[...path]/route.js");
const ollamaRoute = await import("../../src/app/api/v1/api/chat/route.js");

const API_KEY = "invented-account-key";
const ANSWER = "The gates open.";
const CLAUDE_MODEL = "anthropic/claude-opus-5-5";
const OLLAMA_MODEL = "ollama/gpt-oss:20b";
const GEMINI_MODEL = "gemini/gemini-3.8-flash";
const CHAT_MODEL = "gates/gate-model";
const RESPONSES_MODEL = "gates-responses/gate-model";
const COMBO = "gate-combo";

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

const OTHER_ERRORS = [
  ["the chat format", CHAT_MODEL, (message) => ({ error: { message } })],
  ["the chat format, with a type", CHAT_MODEL, claudeError],
  ["the Responses format", RESPONSES_MODEL, (message) => ({ error: { message } })],
  ["Gemini's format", GEMINI_MODEL, (message) => ({ error: { code: 503, message } })],
  ["Gemini's format, in a list", GEMINI_MODEL, (message) => [{ error: { code: 503, message } }]],
  ["Gemini's format, wrapped", GEMINI_MODEL, (message) => ({ response: { error: { message } } })],
];

const MESSAGES = [{ role: "user", content: "Open gate 2" }];
const CONTENTS = [{ role: "user", parts: [{ text: "Open gate 2" }] }];

const post = (path, body, headers = {}) =>
  new Request(`http://localhost${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

const askAsChat = (model, stream) =>
  handleChat(post("/v1/chat/completions", { model, stream, messages: MESSAGES }));
const askAsClaude = (model, stream) =>
  handleChat(post("/v1/messages", { model, stream, max_tokens: 100, messages: MESSAGES }));
const askAsOllama = (model, stream) =>
  ollamaRoute.POST(post("/v1/api/chat", { model, stream, messages: MESSAGES }));
function askAsGemini(model, stream) {
  const path = `${model}:${stream ? "streamGenerateContent" : "generateContent"}`;
  return geminiRoute.POST(post(`/v1beta/models/${path}`, { contents: CONTENTS }), {
    params: Promise.resolve({ path: path.split("/") }),
  });
}
const askAsAntigravity = (model, stream) =>
  handleChat(
    post(
      "/v1/chat/completions",
      { model, userAgent: "antigravity", request: { contents: CONTENTS } },
      { accept: stream ? "text/event-stream" : "application/json" },
    ),
  );

const CLIENTS = [
  ["chat", askAsChat],
  ["Claude", askAsClaude],
  [
    "Responses",
    (model, stream) => handleChat(post("/v1/responses", { model, stream, input: "Open gate 2" })),
  ],
  ["Gemini", askAsGemini],
  ["Antigravity", askAsAntigravity],
  ["Ollama", askAsOllama],
];

const ENDS_NORMALLY = /"(stop|end_turn|STOP|completed)"/;

const jsonObjectsIn = (text) =>
  [...text.matchAll(/^(?:data: )?(\{.+)$/gm)].map(([, json]) => JSON.parse(json));
const errorIn = (objects) =>
  objects.map(({ error, response }) => error ?? response?.error).find(Boolean);

beforeAll(async () => {
  await db.updateSettings({ requireApiKey: false });
  const account = { authType: "apikey", name: "first", apiKey: API_KEY };
  for (const provider of ["anthropic", "ollama", "gemini"]) {
    await db.createProviderConnection({ ...account, provider });
  }
  for (const [apiType, prefix] of [
    ["chat", "gates"],
    ["responses", "gates-responses"],
  ]) {
    const provider = `openai-compatible-${apiType}-gates`;
    const node = {
      type: "openai-compatible",
      name: prefix,
      prefix,
      apiType,
      baseUrl: "http://provider.invalid/v1",
    };
    await db.createProviderNode({ id: provider, ...node });
    await db.createProviderConnection({ ...account, provider, providerSpecificData: node });
  }
});

afterAll(settleRequestBackgroundWork);

beforeEach(() => {
  providerFetch.mockReset();
  saveRequestDetail.mockClear();
});

const providerAnswers = (...bodies) => {
  for (const body of bodies) providerFetch.mockImplementationOnce(async () => Response.json(body));
};

async function useCombo(...models) {
  for (const { id } of await db.getCombos()) await db.deleteCombo(id);
  await db.createCombo({ name: COMBO, models });
}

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
        const error = errorIn(jsonObjectsIn(text));

        expect(response.status).toBe(200);
        expect(error.message ?? error).toBe("busy [REDACTED]");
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
      ["chat", "a whole reply", askAsChat, false],
      ["chat", "a stream", askAsChat, true],
      ["Claude", "a whole reply", askAsClaude, false],
      ["Claude", "a stream", askAsClaude, true],
      ["Ollama", "a whole reply", askAsOllama, false],
      ["Ollama", "a stream", askAsOllama, true],
    ])(
      "gives a %s client that asked for %s the next answer",
      async (_client, _reply, ask, stream) => {
        providerAnswers(bodyWith("busy"), chatCompletion(ANSWER));

        const text = await (await ask(COMBO, stream)).text();

        expect(text).toContain(ANSWER);
        expect(text).not.toContain("busy");
      },
    );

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
