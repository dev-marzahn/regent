import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { kiroFrame, kiroResponse } from "./helpers/executorPruneKiroFrames.js";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const MARK = "Declared by the client";
const PROGRAM = "return await tools.shell({ command: 'pwd' });";
const ARGUMENTS = JSON.stringify({ input: PROGRAM });
const CUSTOM_TOOL = "open_terminal";
const FUNCTION_TOOL = "search";
const clientTools = ([customTool, functionTool]) => [
  { type: "custom", name: customTool, description: MARK },
  {
    type: "function",
    name: functionTool,
    description: MARK,
    parameters: { type: "object", properties: { input: { type: "string" } } },
  },
];

const jsonReply = (body) => Response.json(body);
const sseReply = (events) =>
  new Response(events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

const toolsSentToKiro = ({ conversationState }) =>
  conversationState.currentMessage.userInputMessage.userInputMessageContext.tools;

const declaredNames = (sent) =>
  (sent.tools ?? toolsSentToKiro(sent))
    .map((tool) => tool.function ?? tool.toolSpecification ?? tool)
    .filter(({ description }) => description?.startsWith(MARK))
    .map(({ name }) => name);

function chatReply(names, stream) {
  const toolCalls = names.map((name, index) => ({
    index,
    id: `call_${index}`,
    type: "function",
    function: { name, arguments: ARGUMENTS },
  }));
  const reply = (key) => ({
    id: "chatcmpl-1",
    model: "m",
    choices: [{ index: 0, [key]: { tool_calls: toolCalls }, finish_reason: "tool_calls" }],
    usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
  });
  return stream ? sseReply([reply("delta")]) : jsonReply(reply("message"));
}

function claudeReply(names, stream) {
  const message = { id: "msg_1", type: "message", role: "assistant", model: "m" };
  const usage = { input_tokens: 1, output_tokens: 1 };
  const blocks = names.map((name, index) => ({ type: "tool_use", id: `toolu_${index}`, name }));
  if (!stream) {
    const content = blocks.map((block) => ({ ...block, input: JSON.parse(ARGUMENTS) }));
    return jsonReply({ ...message, content, stop_reason: "tool_use", usage });
  }
  return sseReply([
    { type: "message_start", message: { ...message, content: [], usage } },
    ...blocks.flatMap((block, index) => [
      { type: "content_block_start", index, content_block: { ...block, input: {} } },
      {
        type: "content_block_delta",
        index,
        delta: { type: "input_json_delta", partial_json: ARGUMENTS },
      },
      { type: "content_block_stop", index },
    ]),
    { type: "message_delta", delta: { stop_reason: "tool_use" }, usage },
    { type: "message_stop" },
  ]);
}

const kiroReply = (names) =>
  kiroResponse([
    ...names.map((name, index) =>
      kiroFrame("toolUseEvent", { toolUseId: `tooluse_${index}`, name, input: ARGUMENTS }),
    ),
    kiroFrame("messageStopEvent", { stopReason: "tool_use" }),
  ]);

const outputOf = (stream, text) => {
  if (!stream) return JSON.parse(text).output;
  return Array.from(text.matchAll(/^data: (\{.*)$/gm), ([, json]) => JSON.parse(json))
    .filter(({ type }) => type === "response.output_item.done")
    .map(({ item }) => item);
};

async function askForToolCalls({
  provider,
  model,
  apiKey = "sk-invented",
  replyWith,
  names,
  stream,
}) {
  providerFetch.mockImplementation(async (_, { body }) => {
    const sent = JSON.parse(body);
    return replyWith(declaredNames(sent), sent.stream === true);
  });
  const body = { model, stream, input: "Run pwd", tools: clientTools(names) };
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey },
    sourceFormatOverride: "openai-responses",
    clientRawRequest: { endpoint: "/v1/responses", body, headers: {} },
    connectionId: "test-connection",
  });
  const output = outputOf(stream, await response.text());
  const sent = providerFetch.mock.calls[0][1].body;
  return { output, sent, sentNames: declaredNames(JSON.parse(sent)) };
}

beforeEach(() => {
  providerFetch.mockReset();
});

describe.each([
  ["chat", { provider: "deepseek", model: "deepseek-v4-pro", replyWith: chatReply }],
  ["chat, always streamed", { provider: "openai", model: "gpt-4.1", replyWith: chatReply }],
  [
    "chat, always streamed, with a renamed tool",
    {
      provider: "opencode",
      model: "big-pickle",
      replyWith: chatReply,
      sentNames: ["run_command", FUNCTION_TOOL],
    },
  ],
  ["Claude", { provider: "claude", model: "claude-opus-5-5", replyWith: claudeReply }],
  [
    "Claude, with Claude Code's renamed tools",
    {
      provider: "claude",
      model: "claude-opus-5-5",
      apiKey: "sk-ant-oat01-invented",
      replyWith: claudeReply,
      sentNames: [`${CUSTOM_TOOL}_ide`, `${FUNCTION_TOOL}_ide`],
    },
  ],
  [
    "Claude, always streamed, with a renamed tool",
    {
      provider: "opencode",
      model: "union-alpha",
      replyWith: claudeReply,
      sentNames: ["run_command", FUNCTION_TOOL],
    },
  ],
  [
    "Kiro, with a tool sent under the other tool's own name",
    {
      provider: "kiro",
      model: "claude-sonnet-4.5",
      replyWith: kiroReply,
      names: ["my.tool", "my_tool"],
      sentNames: ["my_tool", "my_tool_2"],
    },
  ],
])(
  "a provider that answers in %s",
  (_, { names = [CUSTOM_TOOL, FUNCTION_TOOL], sentNames = names, ...upstream }) => {
    const [customTool, functionTool] = names;

    it.each([
      ["whole reply", false],
      ["stream", true],
    ])("keeps the name and kind of each tool call in a %s", async (_, stream) => {
      const received = await askForToolCalls({ ...upstream, names, stream });

      expect(received.sentNames).toEqual(sentNames);
      expect(received.sent).not.toContain("_customToolNames");
      expect(received.output).toEqual([
        expect.objectContaining({ type: "custom_tool_call", name: customTool, input: PROGRAM }),
        expect.objectContaining({
          type: "function_call",
          name: functionTool,
          arguments: ARGUMENTS,
        }),
      ]);
    });
  },
);
