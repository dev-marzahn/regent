import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as fc from "fast-check";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

vi.mock("../../open-sse/shared/zedAuth.js", async (importOriginal) => ({
  ...(await importOriginal()),
  resolveZedModels: async () => ({ rawById: new Map() }),
  zedLlmFetch: async (_credentials, path, { fetchOptions }) => ({
    response: await providerFetch(path, fetchOptions),
    token: "invented-llm-token",
  }),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const FIVE_MINUTES = { type: "ephemeral" };
const ONE_HOUR = { type: "ephemeral", ttl: "1h" };
const MODEL = "claude-sonnet-4-5";

const marked = (block, marker) => (marker ? { ...block, cache_control: marker } : block);
const text = (value, marker) => marked({ type: "text", text: value }, marker);
const toolResult = (content, marker) =>
  marked({ type: "tool_result", tool_use_id: "toolu_1", content }, marker);

const readFile = {
  name: "read_file",
  description: "Read a file",
  input_schema: { type: "object", properties: {} },
};
const toolCall = {
  role: "assistant",
  content: [text("Reading."), { type: "tool_use", id: "toolu_1", name: "read_file", input: {} }],
};
const toolLoop = (...lastContent) => [
  { role: "user", content: [text("Fix the bug.")] },
  toolCall,
  { role: "user", content: lastContent },
];
const messagesRequest = (messages, extra = {}) => ({
  model: MODEL,
  max_tokens: 1024,
  system: [text("You are an agent.")],
  tools: [readFile],
  messages,
  ...extra,
});

const chatToolLoop = ({ system, user } = {}) => [
  { role: "system", content: [text("You are an agent.", system)] },
  { role: "user", content: [text("Fix the bug.", user)] },
  {
    role: "assistant",
    content: null,
    tool_calls: [
      { id: "call_1", type: "function", function: { name: "read_file", arguments: "{}" } },
    ],
  },
  { role: "tool", tool_call_id: "call_1", content: "file" },
];
const chatRequest = (messages, extra = {}) => ({ model: MODEL, messages, ...extra });

const claudeCode = {
  endpoint: "/v1/messages",
  format: "claude",
  userAgent: "claude-cli/2.1.353 (external, cli)",
};
const messagesClient = { ...claudeCode, userAgent: "demo-client/1.0" };
const chatClient = {
  endpoint: "/v1/chat/completions",
  format: "openai",
  userAgent: "demo-client/1.0",
};

const claude = { provider: "claude", model: MODEL };
const modelWithoutVision = { provider: "cerebras", model: "gpt-oss-120b" };

async function send(
  body,
  { endpoint, format, userAgent },
  modelInfo = claude,
  { accessToken } = {},
) {
  await handleChatCore({
    body: { ...body },
    modelInfo,
    credentials: { apiKey: "sk-invented", accessToken },
    sourceFormatOverride: format,
    clientRawRequest: { endpoint, body, headers: { "user-agent": userAgent } },
    connectionId: "test-connection",
  });
  const [, { headers, body: sent }] = providerFetch.mock.lastCall;
  const envelope = JSON.parse(sent);
  return {
    beta: new Headers(headers).get("anthropic-beta"),
    body: envelope.provider_request ?? envelope,
  };
}

function markersIn(...parts) {
  const markers = [];
  JSON.stringify(parts, (key, value) => {
    if (key === "cache_control") markers.push(value);
    return value;
  });
  return markers;
}
const messageMarkers = ({ body }) => markersIn(body.messages);
const markersInPromptOrder = ({ body }) => markersIn(body.tools, body.system, body.messages);

beforeEach(() => {
  providerFetch.mockReset().mockImplementation(async () =>
    Response.json({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: MODEL,
      content: [text("Hello")],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  );
});
afterEach(settleRequestBackgroundWork);

const oneHourMessagesRequests = [
  ["on the last message", messagesRequest(toolLoop(toolResult("file", ONE_HOUR)))],
  ["at the top level", messagesRequest(toolLoop(toolResult("file")), { cache_control: ONE_HOUR })],
  ["inside a tool result", messagesRequest(toolLoop(toolResult([text("file", ONE_HOUR)])))],
  ["on a first message", messagesRequest([{ role: "user", content: [text("Hi", ONE_HOUR)] }])],
  [
    "on content sent as a single block",
    messagesRequest([
      { role: "user", content: text("Hi", ONE_HOUR) },
      { role: "assistant", content: [text("Hello")] },
      { role: "user", content: [text("And now?")] },
    ]),
  ],
  [
    "on one of five marked messages",
    messagesRequest(
      [FIVE_MINUTES, FIVE_MINUTES, ONE_HOUR, FIVE_MINUTES, FIVE_MINUTES].map((marker, i) => ({
        role: i % 2 ? "assistant" : "user",
        content: [text(`Turn ${i}`, marker)],
      })),
    ),
  ],
  [
    "on an empty text",
    messagesRequest([{ role: "user", content: [text("Hi"), text("", ONE_HOUR)] }]),
  ],
  [
    "inside a document, with no system prompt or tools",
    messagesRequest(
      [
        {
          role: "user",
          content: [
            { type: "document", source: { type: "content", content: [text("Page 1", ONE_HOUR)] } },
          ],
        },
      ],
      { system: undefined, tools: undefined },
    ),
  ],
];
const oneHourChatRequests = [
  ["on a message", chatRequest(chatToolLoop({ user: ONE_HOUR }))],
  ["at the top level", chatRequest(chatToolLoop(), { cache_control: ONE_HOUR })],
  ["on a first message", chatRequest([{ role: "user", content: [text("Hi", ONE_HOUR)] }])],
];

describe.each([
  ["Claude Code", claudeCode, oneHourMessagesRequests],
  ["another Messages client", messagesClient, oneHourMessagesRequests],
  ["a chat client", chatClient, oneHourChatRequests],
])("one hour asked for by %s", (_name, client, requests) => {
  it.each(requests)("%s covers its messages, on a second attempt too", async (_where, body) => {
    const first = await send(body, client);
    const second = await send(body, client);

    expect(second.body).toEqual(first.body);
    expect(messageMarkers(first)).not.toEqual([]);
    expect(messageMarkers(first).filter(({ ttl }) => ttl !== "1h")).toEqual([]);
    expect(markersInPromptOrder(first).length).toBeLessThanOrEqual(4);
    expect(first.beta).toContain("extended-cache-ttl");
  });
});

const claudeModelsBehindAnExecutor = [
  ["GitHub Copilot", { provider: "github", model: "claude-sonnet-4.6" }],
  ["Zed", { provider: "zed", model: "claude-sonnet-4-5" }],
];

describe.each(claudeModelsBehindAnExecutor)("a Claude model on %s", (_name, modelInfo) => {
  it.each([
    ["Claude Code", claudeCode, messagesRequest(toolLoop(toolResult("file", ONE_HOUR)))],
    ["a chat client", chatClient, chatRequest(chatToolLoop({ user: ONE_HOUR }))],
    [
      "a chat client's first message",
      chatClient,
      chatRequest([{ role: "user", content: [text("Hi", ONE_HOUR)] }]),
    ],
  ])("keeps the one hour asked for by %s", async (_client, client, body) => {
    const lifetimes = messageMarkers(await send(body, client, modelInfo));

    expect(lifetimes).not.toEqual([]);
    expect(lifetimes.filter(({ ttl }) => ttl !== "1h")).toEqual([]);
  });

  it("caches messages for five minutes when nothing is asked for", async () => {
    const sent = await send(chatRequest(chatToolLoop()), chatClient, modelInfo);

    expect(messageMarkers(sent)).toContainEqual(FIVE_MINUTES);
    expect(messageMarkers(sent)).not.toContainEqual(ONE_HOUR);
  });
});

it("the one hour outlives a token refresh on GitHub Copilot", async () => {
  providerFetch
    .mockResolvedValueOnce(new Response("expired", { status: 401 }))
    .mockResolvedValueOnce(Response.json({ token: "renewed", expires_at: 4102444800 }));
  const [[, github]] = claudeModelsBehindAnExecutor;

  const sent = await send(chatRequest(chatToolLoop({ user: ONE_HOUR })), chatClient, github, {
    accessToken: "invented",
  });

  expect(providerFetch).toHaveBeenCalledTimes(3);
  expect(messageMarkers(sent)).toEqual([ONE_HOUR, ONE_HOUR]);
});

const image = {
  type: "image",
  source: { type: "base64", media_type: "image/png", data: "aGk=" },
};

it("an image marked for one hour keeps the messages cached for a model that can't read it", async () => {
  const body = messagesRequest([
    { role: "user", content: [text("Hi")] },
    { role: "assistant", content: [text("Hello")] },
    { role: "user", content: [marked(image, ONE_HOUR)] },
  ]);

  const sent = await send(body, claudeCode, { provider: "glm", model: "glm-5.3" });

  expect(JSON.stringify(sent.body)).not.toContain(image.source.data);
  expect(messageMarkers(sent)).toEqual([ONE_HOUR]);
});

it("an image marked for one hour reaches Claude after a combo's model without vision", async () => {
  const body = messagesRequest([{ role: "user", content: [marked(image, ONE_HOUR)] }]);

  const withoutVision = await send(body, messagesClient, modelWithoutVision);
  const withVision = await send(body, messagesClient);

  expect(JSON.stringify(withoutVision.body)).not.toContain(image.source.data);
  expect(withVision.body.messages[0].content).toEqual([marked(image, ONE_HOUR)]);
});

describe("messages stay cached for five minutes", () => {
  it.each([
    [
      "Claude Code asks for five minutes",
      claudeCode,
      messagesRequest(toolLoop(toolResult("file", FIVE_MINUTES))),
    ],
    [
      "another Messages client asks for nothing",
      messagesClient,
      messagesRequest(toolLoop(toolResult("file"))),
    ],
    [
      "a Messages client asks for one hour on its system prompt only",
      messagesClient,
      messagesRequest(toolLoop(toolResult("file")), {
        system: [text("You are an agent.", ONE_HOUR)],
      }),
    ],
    [
      "a chat client asks for one hour on its system prompt only",
      chatClient,
      chatRequest(chatToolLoop({ system: ONE_HOUR })),
    ],
  ])("when %s", async (_name, client, body) => {
    expect(messageMarkers(await send(body, client))).toEqual([FIVE_MINUTES, FIVE_MINUTES]);
  });
});

describe.each([
  ["Claude Code", claudeCode],
  ["another Messages client", messagesClient],
])("any mix of markers from %s", (_name, client) => {
  const marker = fc.constantFrom(undefined, FIVE_MINUTES, ONE_HOUR);
  const turn = fc.record({ nested: marker, result: marker, reply: marker });

  it("goes out as four at most, with no one-hour marker after a five-minute one", async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(turn, { maxLength: 4 }), turn, marker, async (turns, last, top) => {
        const earlier = turns.flatMap(({ nested, result, reply }) => [
          ...toolLoop(toolResult([text("file", nested)], result)),
          { role: "assistant", content: [text("Done.", reply)] },
        ]);
        const request = messagesRequest(
          [...earlier, ...toolLoop(toolResult([text("file", last.nested)], last.result))],
          marked({ system: [text("You are an agent.", last.reply)] }, top),
        );

        const lifetimes = markersInPromptOrder(await send(request, client)).map(
          ({ ttl }) => ttl ?? "5m",
        );
        expect(lifetimes.length).toBeLessThanOrEqual(4);
        expect(lifetimes.join(" ")).not.toMatch(/5m.*1h/);
      }),
      { numRuns: 60 },
    );
  });
});
