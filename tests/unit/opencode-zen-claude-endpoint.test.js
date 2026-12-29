import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { getProviderModels } = await import("../../open-sse/config/providerModels.js");

const ZEN = "opencode-zen";
const ASKED = "Run pwd";
const ANSWER = "In /tmp";

const messages = [{ role: "user", content: ASKED }];
const CHAT = { format: "openai", endpoint: "/v1/chat/completions", request: { messages } };
const RESPONSES = {
  format: "openai-responses",
  endpoint: "/v1/responses",
  request: { input: ASKED },
};
const CLAUDE = {
  format: "claude",
  endpoint: "/v1/messages",
  request: { messages, max_tokens: 100 },
};

const ENDPOINT = {
  claude: "/zen/v1/messages",
  openai: "/zen/v1/chat/completions",
  "openai-responses": "/zen/v1/responses",
};

const claudeAnswer = () =>
  [
    {
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        content: [],
        usage: { input_tokens: 7, output_tokens: 0 },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: ANSWER } },
    { type: "content_block_stop", index: 0 },
    { type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 3 } },
    { type: "message_stop" },
  ]
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");

async function ask({ format, endpoint, request }, provider, model, stream = false) {
  const body = { model, stream, ...structuredClone(request) };
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-invented" },
    sourceFormatOverride: format,
    clientRawRequest: { endpoint, body, headers: {} },
    connectionId: "test-connection",
  });
  return response;
}

async function sentFor(client, provider, model) {
  await ask(client, provider, model);
  const [url, { body }] = providerFetch.mock.lastCall;
  return { path: new URL(url).pathname, ...JSON.parse(body) };
}

const inClaudeFormat = expect.objectContaining({
  max_tokens: expect.any(Number),
  messages: [{ role: "user", content: [expect.objectContaining({ type: "text", text: ASKED })] }],
});

beforeEach(() => {
  providerFetch.mockReset();
  providerFetch.mockImplementation(
    async () => new Response(claudeAnswer(), { headers: { "content-type": "text/event-stream" } }),
  );
});

describe.each([
  ["chat", CHAT],
  ["Responses", RESPONSES],
])("a %s client on OpenCode Zen", (_name, client) => {
  it("reaches the endpoint of the only format a listed model speaks", async () => {
    const singleFormat = getProviderModels("ocz").filter((m) => m.supportedFormats?.length === 1);
    const reached = {};
    for (const { id } of singleFormat) reached[id] = (await sentFor(client, ZEN, id)).path;

    expect(reached).toEqual(
      Object.fromEntries(singleFormat.map((m) => [m.id, ENDPOINT[m.supportedFormats[0]]])),
    );
  });

  it.each(["claude-opus-5", "qwen3.6-plus", "union-alpha", "claude-unlisted-9"])(
    "sends %s a request in Claude's format with the added tools in Claude's shape",
    async (model) => {
      const sent = await sentFor(client, ZEN, model);

      expect(sent.path).toBe(ENDPOINT.claude);
      expect(sent).toEqual(inClaudeFormat);
      expect(sent.tools.map(({ name }) => name)).toEqual(["bash", "glob", "grep", "read"]);
      for (const tool of sent.tools) {
        expect(tool.input_schema).toEqual({ type: "object", properties: {} });
        expect(tool).not.toHaveProperty("function");
      }
    },
  );
});

it("a Claude client's request for an unlisted Claude model goes to the messages endpoint", async () => {
  const sent = await sentFor(CLAUDE, ZEN, "claude-unlisted-9");

  expect(sent.path).toBe(ENDPOINT.claude);
  expect(sent).toMatchObject(CLAUDE.request);
});

it("a chat client's request for an unlisted Claude model on OpenCode Go goes to its messages endpoint", async () => {
  const sent = await sentFor(CHAT, "opencode-go", "claude-unlisted-9");

  expect(sent.path).toBe("/inference/go/anthropic/v1/messages");
  expect(sent).toEqual(inClaudeFormat);
});

describe.each([
  [
    "chat",
    { ...CHAT, request: { messages: [{ role: "system", content: "Be brief" }, ...messages] } },
  ],
  ["Claude", { ...CLAUDE, request: { ...CLAUDE.request, system: "Be brief" } }],
])("a %s client's request to OpenCode Free", (_name, client) => {
  it.each(["claude-unlisted-9", "gpt-unlisted-9"])(
    "for %s is a chat request on the chat endpoint",
    async (model) => {
      const sent = await sentFor(client, "opencode", model);

      expect(sent.path).toBe("/inference/v1/chat/completions");
      expect(sent.messages.map(({ role }) => role)).toEqual(["system", "user"]);
      expect(sent).not.toHaveProperty("system");
    },
  );
});

describe("the reply of a Claude model on OpenCode Zen", () => {
  it("comes back whole in the client's format", async () => {
    const chat = await (await ask(CHAT, ZEN, "claude-opus-5")).json();
    const responses = await (await ask(RESPONSES, ZEN, "claude-opus-5")).json();

    expect(chat).toMatchObject({
      object: "chat.completion",
      choices: [{ message: { role: "assistant", content: ANSWER }, finish_reason: "stop" }],
    });
    expect(responses).toMatchObject({ object: "response", status: "completed" });
    expect(responses.output).toContainEqual(
      expect.objectContaining({
        type: "message",
        content: [expect.objectContaining({ type: "output_text", text: ANSWER })],
      }),
    );
  });

  it("is streamed in the client's format", async () => {
    const chat = await (await ask(CHAT, ZEN, "claude-opus-5", true)).text();
    const responses = await (await ask(RESPONSES, ZEN, "claude-opus-5", true)).text();

    expect(chat).toContain(ANSWER);
    expect(chat).toContain('"object":"chat.completion.chunk"');
    expect(chat).toContain("data: [DONE]");
    expect(responses).toContain(ANSWER);
    expect(responses).toContain("event: response.output_text.delta");
    expect(responses).toContain("event: response.completed");
    expect(chat + responses).not.toContain("message_start");
  });
});
