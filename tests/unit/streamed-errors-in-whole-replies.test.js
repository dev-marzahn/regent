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
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
const recorded = vi.fn(async () => {});
vi.mock("@/lib/usageDb.js", async () => ({
  ...(await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
  appendRequestLog: (...args) => recorded(...args),
  saveRequestDetail: (...args) => recorded(...args),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { PROVIDERS } = await import("../../open-sse/config/providers.js");
const { addAccounts, API_KEY, askAsChat, CHAT_MODEL, COMBO, GEMINI_MODEL, useCombo } =
  await import("./helpers/gatewayClients.js");

const ANSWER = "The gates open.";
const SECOND_KEY = "second-account-key";
const PROVIDER_IDS = ["api-airforce", "gemini", "anthropic"];

const eventStream = (...events) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

const chatText = { choices: [{ index: 0, delta: { content: ANSWER }, finish_reason: "stop" }] };
const geminiText = {
  candidates: [{ content: { parts: [{ text: ANSWER }] }, finishReason: "STOP" }],
};
const claudeText = [
  { type: "message_start", message: { id: "msg_1", model: "m" } },
  { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
  { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ANSWER } },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } },
  { type: "message_stop" },
];

const wholeEvent = (message) => ({ type: "error", message });
const typedError = (message) => ({ type: "error", error: { type: "overloaded_error", message } });
const wrappedError = (message) => ({ response: { error: { code: 503, message } } });
const wrappedText = (message) => ({ response: { error: message } });

const STREAMED_ERRORS = [
  ["a chat event whose type is error", "api-airforce", [chatText], wholeEvent],
  ["a Gemini error inside response", "gemini", [geminiText], wrappedError],
  ["a Gemini error inside response that is a text", "gemini", [geminiText], wrappedText],
  ["a Gemini event whose type is error", "gemini", [geminiText], wholeEvent],
  ["a Claude event whose type is error", "anthropic", claudeText, wholeEvent],
  ["a Claude event with a type and an error", "anthropic", claudeText, typedError],
];

const registeredForceStream = PROVIDER_IDS.map((id) => [id, PROVIDERS[id].forceStream]);

let modelsAsked = 0;
const modelWithoutCooldown = (provider) => `${provider}/gate-model-${++modelsAsked}`;

const keySentIn = ([url, { headers }]) =>
  [API_KEY, SECOND_KEY].find((key) => JSON.stringify([url, headers]).includes(key));

const providerAnswers = (...replies) => {
  for (const reply of replies) providerFetch.mockImplementationOnce(async () => reply);
};

beforeAll(async () => {
  await addAccounts();
  const account = { authType: "apikey", name: "first", apiKey: API_KEY };
  await db.createProviderConnection({ ...account, provider: "api-airforce" });
  for (const provider of PROVIDER_IDS) {
    const second = { ...account, name: "second", apiKey: SECOND_KEY };
    await db.createProviderConnection({ ...second, provider });
  }
});

beforeEach(() => {
  providerFetch.mockReset();
  recorded.mockClear();
});

afterEach(() => vi.restoreAllMocks());

afterAll(async () => {
  for (const [id, forceStream] of registeredForceStream) PROVIDERS[id].forceStream = forceStream;
  await settleRequestBackgroundWork();
});

describe.each([
  ["that always streams", true],
  ["that streams unasked", false],
])("a client that asked for a whole reply, from a provider %s", (_kind, forceStream) => {
  beforeEach(() => {
    for (const id of PROVIDER_IDS) PROVIDERS[id].forceStream = forceStream;
  });

  describe.each(STREAMED_ERRORS)("%s", (_error, provider, text, errorWith) => {
    it.each([
      ["alone", []],
      ["after text", text],
    ])("fails with the provider's message, without the key, %s", async (_position, before) => {
      const printed = ["log", "warn", "error"].map((method) =>
        vi.spyOn(console, method).mockImplementation(() => {}),
      );
      providerFetch.mockImplementation(async (...request) =>
        eventStream(...before, errorWith(`busy ${keySentIn(request)}`)),
      );

      const response = await askAsChat(modelWithoutCooldown(provider), false);
      const body = await response.text();

      const kept = JSON.stringify([recorded.mock.calls, printed.map(({ mock }) => mock.calls)]);
      expect(response.ok).toBe(false);
      expect(JSON.parse(body).error.message).toContain("busy [REDACTED]");
      expect(body).not.toContain(ANSWER);
      expect(kept).toContain("busy [REDACTED]");
      expect(body + kept).not.toContain(API_KEY);
      expect(body + kept).not.toContain(SECOND_KEY);
    });

    it("gets the answer of the next account", async () => {
      providerAnswers(eventStream(...text, errorWith("busy")), eventStream(...text));

      const reply = await (await askAsChat(modelWithoutCooldown(provider), false)).json();

      expect(reply.choices[0].message.content).toBe(ANSWER);
      expect(providerFetch.mock.calls.map(keySentIn).toSorted()).toEqual([API_KEY, SECOND_KEY]);
    });

    it("gets the answer of a combo's next model", async () => {
      await useCombo(modelWithoutCooldown(provider), CHAT_MODEL);
      const failing = () => eventStream(...text, errorWith("busy"));
      const next = { choices: [{ message: { content: "Next." }, finish_reason: "stop" }] };
      providerAnswers(failing(), failing(), Response.json(next));

      const reply = await (await askAsChat(COMBO, false)).json();

      expect(reply.choices[0].message.content).toBe("Next.");
    });
  });

  it.each([
    ["chat", "api-airforce", [{ ...chatText, error: null }]],
    ["Gemini", "gemini", [{ response: { ...geminiText, error: null } }]],
    ["Claude", "anthropic", claudeText.map((event) => ({ ...event, error: null }))],
  ])("gets the answer of a %s stream whose error is null", async (_format, provider, events) => {
    providerAnswers(eventStream(...events));

    const { choices } = await (await askAsChat(modelWithoutCooldown(provider), false)).json();

    expect(choices[0]).toMatchObject({ message: { content: ANSWER }, finish_reason: "stop" });
  });
});

it.each([
  ["inside response", wrappedError("late")],
  ["in an element whose type is error", wholeEvent("late")],
  ["in an element's own field", { error: { message: "late" } }],
])("a JSON list keeps its answer beside an error %s", async (_place, error) => {
  providerAnswers(Response.json([geminiText, error]));

  const { choices } = await (await askAsChat(GEMINI_MODEL, false)).json();

  expect(choices[0]).toMatchObject({ message: { content: ANSWER }, finish_reason: "stop" });
});
