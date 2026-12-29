import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { settleRequestBackgroundWork } from "./helpers/requestBackgroundWork.js";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const readFile = {
  name: "read_file",
  description: "Read a file",
  input_schema: { type: "object", properties: { path: { type: "string" } } },
};
const listFiles = {
  name: "list_files",
  description: "List the files in a folder",
  input_schema: { type: "object", properties: { folder: { type: "string" } } },
};
const webSearch = { type: "web_search_20250305", name: "web_search", max_uses: 3 };
const messagesTools = [{ type: "custom", ...readFile }, listFiles, webSearch];

const withoutCacheMarker = ({ cache_control: _marker, ...tool }) => tool;

async function toolsSentTo({ provider, model }, tools, { endpoint, format }) {
  const body = { model, max_tokens: 64, messages: [{ role: "user", content: "Hi" }], tools };
  await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-invented" },
    sourceFormatOverride: format,
    clientRawRequest: { endpoint, body, headers: { "user-agent": "demo-client/1.0" } },
    connectionId: "test-connection",
  });
  return JSON.parse(providerFetch.mock.lastCall[1].body).tools?.map(withoutCacheMarker);
}

const messagesClient = { endpoint: "/v1/messages", format: "claude" };
const chatClient = { endpoint: "/v1/chat/completions", format: "openai" };

const glm = { provider: "glm", model: "glm-5.3" };
const anthropic = { provider: "anthropic", model: "claude-sonnet-4-5" };
const minimax = { provider: "minimax", model: "MiniMax-M3" };
const minimaxChina = { provider: "minimax-cn", model: "MiniMax-M3" };
const deepseek = { provider: "deepseek", model: "deepseek-v4-pro" };
const claude = { provider: "claude", model: "claude-sonnet-4-5" };

beforeEach(() => {
  providerFetch.mockReset().mockImplementation(async () =>
    Response.json({
      id: "msg_1",
      type: "message",
      role: "assistant",
      model: "demo",
      content: [{ type: "text", text: "Hello" }],
      stop_reason: "end_turn",
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  );
});
afterEach(settleRequestBackgroundWork);

describe("Tools a Messages client declares", () => {
  const typed = (tool) => ({ ...tool, type: "custom" });

  it.each([
    ["GLM", glm, [readFile, listFiles]],
    ["Anthropic with an API key", anthropic, [readFile, listFiles]],
    ["MiniMax", minimax, [typed(readFile), typed(listFiles)]],
    ["MiniMax China", minimaxChina, [typed(readFile), typed(listFiles)]],
    ["DeepSeek", deepseek, [readFile, listFiles, webSearch]],
    ["Claude", claude, messagesTools],
  ])("reach %s in the shape it accepts", async (_label, target, expected) => {
    expect(await toolsSentTo(target, messagesTools, messagesClient)).toEqual(expected);
  });

  it("reach the provider without an input schema, so that it can report the mistake", async () => {
    const tools = [{ type: "custom", name: "read_file" }, { name: "list_files" }];
    expect(await toolsSentTo(glm, tools, messagesClient)).toEqual([
      { name: "read_file" },
      { name: "list_files" },
    ]);
  });
});

it("A chat client's nested custom tool reaches Anthropic beside its function tool", async () => {
  const chatTools = [
    { type: "custom", custom: { name: "run_program", format: { type: "text" } } },
    {
      type: "function",
      function: {
        name: readFile.name,
        description: readFile.description,
        parameters: readFile.input_schema,
      },
    },
  ];
  expect(await toolsSentTo(anthropic, chatTools, chatClient)).toEqual([
    {
      name: "run_program",
      description: "",
      input_schema: expect.objectContaining({ required: ["input"] }),
    },
    readFile,
  ]);
});
