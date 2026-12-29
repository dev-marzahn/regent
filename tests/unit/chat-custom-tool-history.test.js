import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { translateRequest } from "../../open-sse/translator/index.js";

const INPUT = '*** Begin Patch\n+ "quoted"';
const parameters = { type: "object", properties: { query: { type: "string" } } };
const LOOKUP = { type: "function", function: { name: "lookup", parameters } };
const lookupCall = {
  id: "call_2",
  type: "function",
  function: { name: "lookup", arguments: '{"query":"x"}' },
};
const customCall = (name) => ({ id: "call_1", type: "custom", custom: { name, input: INPUT } });
const functionCall = (name) => ({
  id: "call_1",
  type: "function",
  function: { name, arguments: JSON.stringify({ input: INPUT }) },
});

const conversation = (...tool_calls) => [
  { role: "user", content: "Fix it" },
  { role: "assistant", content: null, tool_calls },
  { role: "tool", tool_call_id: "call_1", content: "patched" },
  { role: "tool", tool_call_id: "call_2", content: "found" },
  { role: "user", content: "Thanks" },
];

const geminiHistory = ({ contents, tools }) => {
  const parts = contents.flatMap((content) => content.parts);
  const responses = parts.flatMap((part) => part.functionResponse ?? []);
  return {
    conversation: contents,
    declared: tools?.[0].functionDeclarations.map((tool) => tool.name),
    calls: parts
      .flatMap((part) => part.functionCall ?? [])
      .map(({ id, name, args }) => {
        const { result } = responses.find((sent) => sent.id === id && sent.name === name).response;
        return { name, args, result: result.result ?? result };
      }),
  };
};
const cloudCodeHistory = ({ request }) => geminiHistory(request);
const claudeHistory = ({ messages, tools }) => {
  const blocks = messages.flatMap((message) => message.content);
  return {
    conversation: messages,
    declared: tools?.map((tool) => tool.name),
    calls: blocks
      .filter((block) => block.type === "tool_use")
      .map(({ id, name, input }) => ({
        name,
        args: input,
        result: blocks.find((block) => block.tool_use_id === id)?.content,
      })),
  };
};
const kiroHistory = ({ conversationState: { history, currentMessage } }) => {
  const { tools, toolResults } = currentMessage.userInputMessage.userInputMessageContext ?? {};
  return {
    conversation: [...history, currentMessage],
    declared: tools?.map((tool) => tool.toolSpecification.name),
    calls: history
      .flatMap((turn) => turn.assistantResponseMessage?.toolUses ?? [])
      .map(({ toolUseId, name, input }) => ({
        name,
        args: input,
        result: toolResults.find((result) => result.toolUseId === toolUseId)?.content[0].text,
      })),
  };
};
const ollamaHistory = ({ messages, tools }) => ({
  conversation: messages,
  declared: tools?.map((tool) => tool.function.name),
  calls: messages
    .flatMap((message) => message.tool_calls ?? [])
    .map(({ function: { name, arguments: args } }) => ({
      name,
      args,
      result: messages.find((message) => message.tool_name === name)?.content,
    })),
});
const commandCodeHistory = ({ params: { messages, tools } }) => {
  const blocks = messages.flatMap((message) => message.content);
  return {
    conversation: messages,
    declared: tools?.map((tool) => tool.name),
    calls: blocks
      .filter((block) => block.type === "tool-call")
      .map(({ toolCallId, toolName, input }) => ({
        name: toolName,
        args: input,
        result: blocks.find(
          (block) =>
            block.type === "tool-result" &&
            block.toolCallId === toolCallId &&
            block.toolName === toolName,
        )?.output.value,
      })),
  };
};
const cursorHistory = ({ messages, tools }) => ({
  conversation: messages,
  declared: tools?.map((tool) => tool.function.name),
  calls: messages
    .flatMap((message) => message.tool_calls ?? [])
    .map(({ id, function: { name, arguments: args } }) => {
      const about = `<tool_name>${name}</tool_name>\n<tool_call_id>${id}</tool_call_id>`;
      const { content } = messages.find((message) => message.content.includes(about)) ?? {};
      return {
        name,
        args: JSON.parse(args),
        result: content?.match(/<result>(.*)<\/result>/)[1],
      };
    }),
});

const SUBSCRIPTION = { accessToken: "sk-ant-oat-invented" };

beforeEach(() => vi.useFakeTimers({ now: 0, toFake: ["Date"] }));
afterEach(() => vi.useRealTimers());

describe.each([
  ["Gemini", "gemini", "gemini-2.5-flash", geminiHistory],
  ["Gemini CLI", "gemini-cli", "gemini-3.1-pro-preview", cloudCodeHistory],
  ["Vertex", "vertex", "gemini-2.5-flash", geminiHistory],
  ["Gemini on Antigravity", "antigravity", "gemini-4-carbon-low", cloudCodeHistory],
  ["Claude on Antigravity", "antigravity", "claude-opus-5-5", cloudCodeHistory],
  ["Claude", "claude", "claude-opus-5", claudeHistory],
  ["a Claude subscription", "claude", "claude-opus-5", claudeHistory, SUBSCRIPTION, "claude"],
  ["Kiro", "kiro", "claude-opus-5.5", kiroHistory],
  ["Ollama", "ollama", "gpt-oss:20b", ollamaHistory],
  ["CommandCode", "commandcode", "deepseek/deepseek-v4-pro", commandCodeHistory],
  ["Cursor", "cursor", "default", cursorHistory],
])(
  "a chat client's earlier custom tool call on %s",
  (_, format, model, readHistory, credentials = null, provider = null) => {
    const send = (request) =>
      readHistory(translateRequest("openai", format, model, request, true, credentials, provider));

    it.each([
      ["a plain name", "patch"],
      ["a name some providers refuse", "my__patch/v1"],
    ])("carries its input, its result and the declared tool's sent name, for %s", (_, name) => {
      const request = {
        messages: conversation(customCall(name), lookupCall),
        tools: [{ type: "custom", custom: { name } }, LOOKUP],
      };
      const asSent = structuredClone(request);

      const { declared, calls } = send(request);

      expect(calls).toEqual([
        { name: declared[0], args: { input: INPUT }, result: "patched" },
        { name: declared[1], args: { query: "x" }, result: "found" },
      ]);
      expect(request).toEqual(asSent);
    });

    it("reads like an earlier function call when the request declares no tools", () => {
      const sent = send({ messages: conversation(customCall("patch"), lookupCall) });

      expect(JSON.stringify(sent.conversation)).toContain("Begin Patch");
      expect(sent.conversation).toEqual(
        send({ messages: conversation(functionCall("patch"), lookupCall) }).conversation,
      );
    });
  },
);

it("a chat provider gets earlier custom tool calls as the client sent them", () => {
  const messages = conversation(customCall("patch"), lookupCall);

  const sent = translateRequest("openai", "openai", "deepseek-v4-pro", {
    messages: structuredClone(messages),
    tools: [{ type: "custom", name: "patch" }],
  });

  expect(sent.messages).toEqual(messages);
});
