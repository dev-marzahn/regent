import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
const saveRequestUsage = vi.fn(async () => {});
const saveRequestDetail = vi.fn(async () => {});
vi.mock("@/lib/usageDb.js", async () => ({
  ...(await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
  saveRequestUsage: (...args) => saveRequestUsage(...args),
  saveRequestDetail: (...args) => saveRequestDetail(...args),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { calculateCostFromTokens } = await import("../../open-sse/providers/pricing.js");

const PRICE = { input: 1, output: 2, cached: 0.5, reasoning: 12 };

const PROVIDER = { provider: "openai-compatible-responses-invented", model: "m" };
const CHAT = {
  sourceFormatOverride: "openai",
  endpoint: "/v1/chat/completions",
  request: { messages: [{ role: "user", content: "Open the gates" }] },
};
const RESPONSES = {
  sourceFormatOverride: "openai-responses",
  endpoint: "/v1/responses",
  request: { input: "Open the gates" },
};
const CLAUDE = {
  sourceFormatOverride: "claude",
  endpoint: "/v1/messages",
  request: { max_tokens: 100, messages: [{ role: "user", content: "Open the gates" }] },
};

const USAGE = {
  input_tokens: 100,
  output_tokens: 12,
  total_tokens: 112,
  input_tokens_details: { cached_tokens: 40 },
  output_tokens_details: { reasoning_tokens: 8 },
};
const CHAT_USAGE_WITHOUT_REASONING = {
  prompt_tokens: 100,
  completion_tokens: 12,
  total_tokens: 112,
  prompt_tokens_details: { cached_tokens: 40 },
};
const CHAT_USAGE = {
  ...CHAT_USAGE_WITHOUT_REASONING,
  completion_tokens_details: { reasoning_tokens: 8 },
};
const RECORDED_WITHOUT_REASONING = {
  prompt_tokens: 100,
  completion_tokens: 12,
  cached_tokens: 40,
};
const RECORDED_USAGE = { ...RECORDED_WITHOUT_REASONING, reasoning_tokens: 8 };

const MESSAGE = {
  id: "msg_1",
  type: "message",
  role: "assistant",
  content: [{ type: "output_text", text: "The gates" }],
};
const TOOL_CALL = {
  id: "fc_1",
  type: "function_call",
  call_id: "call-1",
  name: "open_gate",
  arguments: '{"gate":',
};
const DELTAS = {
  message: [{ type: "response.output_text.delta", item_id: "msg_1", delta: "The gates" }],
  function_call: [
    { type: "response.output_item.added", item: { ...TOOL_CALL, arguments: "" } },
    { type: "response.function_call_arguments.delta", item_id: "fc_1", delta: '{"gate":' },
  ],
};

const eventStream = (events) =>
  new Response(
    events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(""),
    { headers: { "content-type": "text/event-stream" } },
  );

async function send(client, reply, { stream }) {
  providerFetch.mockResolvedValue(reply);
  const body = { ...structuredClone(client.request), model: PROVIDER.model, stream };
  const { response } = await handleChatCore({
    body,
    modelInfo: PROVIDER,
    credentials: { apiKey: "sk-invented" },
    sourceFormatOverride: client.sourceFormatOverride,
    clientRawRequest: { endpoint: client.endpoint, body, headers: {} },
    connectionId: "test-connection",
  });
  return response;
}

async function streamed(client, events) {
  const text = await (await send(client, eventStream(events), { stream: true })).text();
  return [...text.matchAll(/^data: (\{.+)$/gm)].map(([, data]) => JSON.parse(data));
}

const endingOf = (chunks) =>
  chunks.flatMap(({ choices = [] }) => choices).filter(({ finish_reason }) => finish_reason);
const recordedUsage = () => saveRequestUsage.mock.calls.map(([{ tokens }]) => tokens);

const cutOff = (item, incomplete_details) => ({
  id: "resp_1",
  object: "response",
  status: "incomplete",
  incomplete_details,
  output: [item],
  usage: USAGE,
});
const cutOffEvents = (response) => [
  ...DELTAS[response.output[0].type],
  { type: "response.incomplete", response },
];

beforeEach(() => {
  providerFetch.mockReset();
  saveRequestUsage.mockClear();
  saveRequestDetail.mockClear();
});

describe("a streamed Responses reply that was cut off", () => {
  it.each([
    ["at the token limit", MESSAGE, { reason: "max_output_tokens" }, "length"],
    ["by the content filter", MESSAGE, { reason: "content_filter" }, "content_filter"],
    ["during a tool call", TOOL_CALL, { reason: "max_output_tokens" }, "length"],
    ["by the filter in a tool call", TOOL_CALL, { reason: "content_filter" }, "content_filter"],
    ["without a reason", MESSAGE, null, "length"],
    ["for an unknown reason", TOOL_CALL, { reason: "moonrise" }, "length"],
  ])("%s ends for a chat client as the whole reply does", async (_, item, details, finish) => {
    const response = cutOff(item, details);
    const whole = await (await send(CHAT, Response.json(response), { stream: false })).json();
    const chunks = await streamed(CHAT, cutOffEvents(response));

    expect(whole.choices[0].finish_reason).toBe(finish);
    expect(endingOf(chunks)).toEqual([{ index: 0, delta: {}, finish_reason: finish }]);
    expect(chunks.at(-1).usage).toEqual(CHAT_USAGE);
    expect(whole.usage).toEqual(CHAT_USAGE);
  });

  it.each([
    ["a chat client", CHAT],
    ["a Responses client", RESPONSES],
  ])("is recorded with the provider's token counts for %s", async (_, client) => {
    await streamed(client, cutOffEvents(cutOff(MESSAGE, { reason: "max_output_tokens" })));

    expect(recordedUsage()).toEqual([expect.objectContaining(RECORDED_USAGE)]);
    expect(recordedUsage()[0]).not.toHaveProperty("estimated");
  });
});

describe("a streamed Responses reply with another ending", () => {
  const FINISHED = { response: { usage: USAGE } };
  const FAILURE = { error: { message: "Overloaded" } };
  const COUNTED = [expect.objectContaining(RECORDED_USAGE)];

  it.each([
    ["response.completed", "message", [FINISHED], "stop", COUNTED],
    ["response.completed", "function_call", [FINISHED], "tool_calls", COUNTED],
    ["response.done", "message", [FINISHED], "stop", COUNTED],
    ["response.failed", "message", [{ response: FAILURE }], "error", []],
    ["error", "message", [FAILURE], "error", []],
    ["no terminal event", "message", [], "stop", []],
    ["no terminal event", "function_call", [], "tool_calls", []],
  ])("%s after a %s keeps its ending", async (type, item, terminal, finish, recorded) => {
    const terminalEvents = terminal.map((data) => ({ type, ...data }));
    const chunks = await streamed(CHAT, [...DELTAS[item], ...terminalEvents]);

    expect(endingOf(chunks)).toMatchObject([{ finish_reason: finish }]);
    expect(recordedUsage()).toEqual(recorded);
  });
});

describe("the token counts of a completed Responses reply", () => {
  const completed = (usage) => ({
    id: "resp_1",
    object: "response",
    status: "completed",
    output: [MESSAGE],
    usage,
  });
  const completedEvents = (usage) => [
    ...DELTAS.message,
    { type: "response.completed", response: completed(usage) },
  ];

  it("reach a streaming chat client as they reach one that asked for no stream", async () => {
    const reply = Response.json(completed(USAGE));
    const whole = await (await send(CHAT, reply, { stream: false })).json();
    const chunks = await streamed(CHAT, completedEvents(USAGE));

    expect(chunks.at(-1).usage).toEqual(CHAT_USAGE);
    expect(whole.usage).toEqual(CHAT_USAGE);
  });

  it.each([
    ["a chat client", CHAT],
    ["a Claude client", CLAUDE],
  ])("are recorded for %s the same whether the reply is streamed or not", async (_, client) => {
    await send(client, Response.json(completed(USAGE)), { stream: false });
    await streamed(client, completedEvents(USAGE));

    const recorded = { ...RECORDED_USAGE, total_tokens: 112, cache_creation_input_tokens: 0 };
    expect(recordedUsage()).toEqual([recorded, recorded]);
    const costs = recordedUsage().map((tokens) => calculateCostFromTokens(tokens, PRICE));
    expect(costs[0]).toBeCloseTo(0.000184, 12);
    expect(costs[1]).toBe(costs[0]);
  });

  it("reach a streaming Claude client without the reasoning", async () => {
    const events = await streamed(CLAUDE, completedEvents(USAGE));

    expect(events.find(({ type }) => type === "message_delta").usage).toEqual({
      input_tokens: 60,
      output_tokens: 12,
      cache_read_input_tokens: 40,
    });
  });

  const WITHOUT_REASONING = [
    ["no details", undefined],
    ["details that are null", null],
    ["a count of 0", { reasoning_tokens: 0 }],
  ];
  const MALFORMED_REASONING = [
    ["a negative count", { reasoning_tokens: -8 }],
    ["a fractional count", { reasoning_tokens: 7.5 }],
    ["a count written as text", { reasoning_tokens: "8" }],
    ["a count in a list", { reasoning_tokens: [8] }],
  ];

  it.each([...WITHOUT_REASONING, ...MALFORMED_REASONING])(
    "leave out the reasoning of a whole reply for %s",
    async (_, output_tokens_details) => {
      const reply = Response.json(completed({ ...USAGE, output_tokens_details }));
      const whole = await (await send(CHAT, reply, { stream: false })).json();

      expect(whole.usage).toEqual(CHAT_USAGE_WITHOUT_REASONING);
      expect(recordedUsage()).toEqual([expect.objectContaining(RECORDED_WITHOUT_REASONING)]);
      expect(recordedUsage()[0]).not.toHaveProperty("reasoning_tokens");
    },
  );

  it.each(MALFORMED_REASONING)(
    "leave %s out of the request detail and of a Responses client's whole reply",
    async (_, output_tokens_details) => {
      const usage = { ...USAGE, output_tokens_details };
      const asJson = Response.json(completed(usage));
      const whole = await (await send(RESPONSES, asJson, { stream: false })).json();
      const asEvents = eventStream(completedEvents(usage));
      const collected = await (await send(RESPONSES, asEvents, { stream: false })).json();

      const { output_tokens_details: _malformed, ...validCounts } = usage;
      expect(whole.usage).toEqual(validCounts);
      expect(collected.usage).toEqual(validCounts);
      const [[detail]] = saveRequestDetail.mock.calls;
      expect(detail.tokens).toMatchObject(RECORDED_WITHOUT_REASONING);
      expect(detail.tokens.reasoning_tokens).toBeUndefined();
    },
  );

  it.each([
    ["no reasoning or cached count", {}, {}],
    ["a malformed reasoning count", { reasoning_tokens: "8" }, {}],
    ["a reasoning count of 0", { reasoning_tokens: 0 }, { reasoning_tokens: 0 }],
    ["a reasoning count", { reasoning_tokens: 8 }, { reasoning_tokens: 8 }],
  ])(
    "keep their other details in a Responses client's whole reply with %s",
    async (_, reported, kept) => {
      const usage = {
        ...USAGE,
        input_tokens_details: { audio_tokens: 5 },
        output_tokens_details: { ...reported, audio_tokens: 3 },
      };
      const asJson = Response.json(completed(usage));
      const whole = await (await send(RESPONSES, asJson, { stream: false })).json();
      const asEvents = eventStream(completedEvents(usage));
      const collected = await (await send(RESPONSES, asEvents, { stream: false })).json();

      const expected = { ...usage, output_tokens_details: { ...kept, audio_tokens: 3 } };
      expect(whole.usage).toEqual(expected);
      expect(collected.usage).toEqual(expected);
    },
  );

  it.each([...WITHOUT_REASONING, ...MALFORMED_REASONING])(
    "leave out the reasoning of a streamed reply for %s",
    async (_, output_tokens_details) => {
      const chunks = await streamed(CHAT, completedEvents({ ...USAGE, output_tokens_details }));

      expect(endingOf(chunks)).toMatchObject([{ finish_reason: "stop" }]);
      expect(chunks.at(-1).usage).toEqual(CHAT_USAGE_WITHOUT_REASONING);
      expect(recordedUsage()).toEqual([expect.objectContaining(RECORDED_WITHOUT_REASONING)]);
      expect(recordedUsage()[0]).not.toHaveProperty("reasoning_tokens");
    },
  );
});
