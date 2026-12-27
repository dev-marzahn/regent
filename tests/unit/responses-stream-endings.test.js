import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
const saveRequestUsage = vi.fn(async () => {});
vi.mock("@/lib/usageDb.js", async () => ({
  ...(await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
  saveRequestUsage: (...args) => saveRequestUsage(...args),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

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

const USAGE = {
  input_tokens: 100,
  output_tokens: 12,
  total_tokens: 112,
  input_tokens_details: { cached_tokens: 40 },
};
const CHAT_USAGE = {
  prompt_tokens: 100,
  completion_tokens: 12,
  total_tokens: 112,
  prompt_tokens_details: { cached_tokens: 40 },
};
const RECORDED_USAGE = { prompt_tokens: 100, completion_tokens: 12, cached_tokens: 40 };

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
  chunks.filter(({ choices }) => choices[0].finish_reason).map(({ choices }) => choices[0]);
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
    ["response.failed", "message", [{ response: FAILURE }], "stop", []],
    ["error", "message", [FAILURE], "stop", []],
    ["no terminal event", "message", [], "stop", []],
    ["no terminal event", "function_call", [], "tool_calls", []],
  ])("%s after a %s keeps its ending", async (type, item, terminal, finish, recorded) => {
    const terminalEvents = terminal.map((data) => ({ type, ...data }));
    const chunks = await streamed(CHAT, [...DELTAS[item], ...terminalEvents]);

    expect(endingOf(chunks)).toMatchObject([{ finish_reason: finish }]);
    expect(recordedUsage()).toEqual(recorded);
  });
});
