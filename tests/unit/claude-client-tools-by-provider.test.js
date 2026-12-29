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

async function bodySentTo({ provider, model }, fields, { endpoint, format, headers }) {
  const messages = [{ role: "user", content: "Hi" }];
  const body = { model, max_tokens: 64, messages, ...structuredClone(fields) };
  await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-invented" },
    sourceFormatOverride: format,
    clientRawRequest: { endpoint, body, headers: { "user-agent": "demo-client/1.0", ...headers } },
    connectionId: "test-connection",
  });
  return JSON.parse(providerFetch.mock.lastCall[1].body);
}

async function toolsSentTo(target, tools, client) {
  return (await bodySentTo(target, { tools }, client)).tools?.map(withoutCacheMarker);
}

const messagesClient = { endpoint: "/v1/messages", format: "claude" };
const chatClient = { endpoint: "/v1/chat/completions", format: "openai" };

const glm = { provider: "glm", model: "glm-5.3" };
const anthropic = { provider: "anthropic", model: "claude-sonnet-4-5" };
const anthropicCompatible = { provider: "anthropic-compatible-demo", model: "claude-sonnet-4-5" };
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
    ["Anthropic with an API key", anthropic, [readFile, listFiles, webSearch]],
    ["an Anthropic-compatible provider", anthropicCompatible, [readFile, listFiles]],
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

describe("The tools Anthropic runs itself", () => {
  const webFetch = { type: "web_fetch_20250910", name: "web_fetch" };
  const codeExecution = { type: "code_execution_20250825", name: "code_execution" };
  const toolsAnthropicRuns = [webSearch, webFetch, codeExecution];
  const bash = { type: "bash_20250124", name: "bash" };
  const ownWebSearch = { ...readFile, name: "web_search" };
  const forced = (name) => ({ type: "tool", name });

  beforeEach(() => {
    const refusal = { error: { message: "Refused" } };
    providerFetch.mockImplementation(async () => Response.json(refusal, { status: 400 }));
  });

  const topLevelTools = ({ tools }) => tools;
  const copilotClaude = { provider: "github", model: "claude-sonnet-4.5" };
  const openRouter = { provider: "openrouter", model: "anthropic/claude-sonnet-4.5" };
  const codex = { provider: "codex", model: "gpt-5.4" };
  const gemini = { provider: "gemini", model: "gemini-2.5-flash" };
  const kiro = { provider: "kiro", model: "claude-sonnet-4.5" };

  const otherProviders = [
    ["Copilot's Claude models", copilotClaude, topLevelTools, (tool) => tool.name],
    ["OpenRouter", openRouter, topLevelTools, (tool) => tool.function.name],
    ["Codex", codex, topLevelTools, (tool) => tool.name],
    [
      "Gemini",
      gemini,
      ({ tools }) => tools?.flatMap((tool) => tool.functionDeclarations),
      (tool) => tool.name,
    ],
    [
      "Kiro",
      kiro,
      ({ conversationState }) =>
        conversationState.currentMessage.userInputMessage.userInputMessageContext?.tools,
      (tool) => tool.toolSpecification.name,
    ],
  ];

  it.each(otherProviders)("are left out for %s", async (_label, target, declaredIn, nameOf) => {
    const tools = [readFile, ...toolsAnthropicRuns];
    const sent = await bodySentTo(target, { tools }, messagesClient);
    expect(declaredIn(sent).map(nameOf)).toEqual(["read_file"]);
  });

  it.each(otherProviders)(
    "leave the client's own tools for %s as they were",
    async (_label, target, declaredIn, nameOf) => {
      const own = [ownWebSearch, { name: "list_files" }, bash];
      const alone = declaredIn(await bodySentTo(target, { tools: own }, messagesClient));
      const tools = [webFetch, codeExecution, ...own];
      const beside = declaredIn(await bodySentTo(target, { tools }, messagesClient));
      expect(beside.map(nameOf)).toEqual(["web_search", "list_files", "bash"]);
      expect(beside).toEqual(alone);
    },
  );

  describe.each(["any", "none"])("with the choice %s and no other tools", (type) => {
    it.each(otherProviders)(
      "leave no tools and no choice for %s",
      async (_label, target, declaredIn) => {
        const toolFields = { tools: toolsAnthropicRuns, tool_choice: { type } };
        const sent = await bodySentTo(target, toolFields, messagesClient);
        expect(declaredIn(sent)).toBeUndefined();
        expect(sent).not.toHaveProperty("tool_choice");
      },
    );
  });

  describe("for a provider whose executor adds its own tools", () => {
    const zenChat = { provider: "opencode-zen", model: "gemini-3.5-flash" };
    const zenResponses = { provider: "opencode-zen", model: "gpt-5.4" };
    const zenMuseSpark = { provider: "opencode-zen", model: "muse-spark-1.3" };
    const zenFree = { provider: "opencode-zen", model: "deepseek-v4-flash-free" };
    const openCodeFree = { provider: "opencode", model: "deepseek-v4-flash-free" };
    const paidZenModels = [
      ["Zen's chat models", zenChat],
      ["Zen's Responses models", zenResponses],
      ["Zen's Muse Spark", zenMuseSpark],
    ];

    const sentWithChoice = async (target, tool_choice) => {
      const toolFields = { tools: toolsAnthropicRuns, tool_choice };
      const { tools, ...sent } = await bodySentTo(target, toolFields, messagesClient);
      return { ...sent, toolNames: tools.map((tool) => tool.name ?? tool.function.name) };
    };

    it.each(paidZenModels)("keep the added tools from being called by %s", async (_label, zen) => {
      const { toolNames, tool_choice } = await sentWithChoice(zen, { type: "none" });
      expect(toolNames).toEqual(["bash", "glob", "grep", "read"]);
      expect(tool_choice).toBe("none");
    });

    it.each(paidZenModels)("leave out every other choice for %s", async (_label, zen) => {
      for (const choice of [{ type: "auto" }, { type: "any" }, forced("web_search")]) {
        expect(await sentWithChoice(zen, choice)).not.toHaveProperty("tool_choice");
      }
    });

    it.each([
      ["Zen's free models", zenFree],
      ["OpenCode Free's models", openCodeFree],
    ])("leave out the none that %s refuse", async (_label, free) => {
      const { toolNames, tool_choice } = await sentWithChoice(free, { type: "none" });
      expect(toolNames).not.toHaveLength(0);
      expect(tool_choice).not.toBe("none");
    });
  });

  it.each([
    ["Copilot's Claude models", copilotClaude, forced("read_file")],
    ["OpenRouter", openRouter, { type: "function", function: { name: "read_file" } }],
    ["Codex", codex, { type: "function", name: "read_file" }],
  ])("are not forced on %s, but the client's own are", async (_label, target, ownForced) => {
    const choiceSent = async (name) => {
      const toolFields = { tools: [readFile, ...toolsAnthropicRuns], tool_choice: forced(name) };
      return (await bodySentTo(target, toolFields, messagesClient)).tool_choice;
    };
    expect(await choiceSent("web_search")).toBeUndefined();
    expect(await choiceSent("read_file")).toEqual(ownForced);
  });

  it.each([
    ["Claude", claude],
    ["Anthropic with an API key", anthropic],
  ])("reach %s with the choice that forces one", async (_label, target) => {
    const tool_choice = forced("web_search");
    const toolFields = { tools: toolsAnthropicRuns, tool_choice };
    const sent = await bodySentTo(target, toolFields, messagesClient);
    expect(sent.tools.map(withoutCacheMarker)).toEqual(toolsAnthropicRuns);
    expect(sent.tool_choice).toEqual(tool_choice);
  });
});

describe("The tools Anthropic defines", () => {
  const bash = { type: "bash_20250124", name: "bash" };
  const toolSearch = { type: "tool_search_tool_regex", name: "tool_search_tool_regex" };
  const deferred = { ...listFiles, defer_loading: true };
  const definedByAnthropic = [
    bash,
    { type: "text_editor_20250728", name: "str_replace_based_edit_tool", max_characters: 9000 },
    { type: "computer_20250124", name: "computer", display_width_px: 800, display_height_px: 600 },
    { type: "memory_20250818", name: "memory" },
    { type: "tool_search_tool_bm25_20251119", name: "tool_search_tool_bm25" },
    toolSearch,
  ];

  it.each(definedByAnthropic)("reach Anthropic when $type is forced", async (tool) => {
    const tool_choice = { type: "tool", name: tool.name };
    const toolFields = { tools: [readFile, ...definedByAnthropic], tool_choice };
    const sent = await bodySentTo(anthropic, toolFields, messagesClient);
    expect(sent.tools.map(withoutCacheMarker)).toEqual([readFile, ...definedByAnthropic]);
    expect(sent.tool_choice).toEqual(tool_choice);
  });

  it("are left out for an Anthropic-compatible provider and GLM", async () => {
    for (const target of [anthropicCompatible, glm]) {
      const tools = [readFile, ...definedByAnthropic];
      expect(await toolsSentTo(target, tools, messagesClient)).toEqual([readFile]);
    }
  });

  it("reach Anthropic with the cache marker on the tool search, not on a deferred tool", async () => {
    const { tools } = await bodySentTo(
      anthropic,
      { tools: [toolSearch, deferred] },
      messagesClient,
    );
    expect(tools).toEqual([{ ...toolSearch, cache_control: expect.any(Object) }, deferred]);
  });

  it("reach Anthropic with the beta the client asks for", async () => {
    const headers = { "anthropic-beta": "computer-use-2025-01-24" };
    await bodySentTo(anthropic, { tools: definedByAnthropic }, { ...messagesClient, headers });
    const sentHeaders = new Headers(providerFetch.mock.lastCall[1].headers);
    expect(sentHeaders.get("anthropic-beta").split(",")).toContain("computer-use-2025-01-24");
  });

  describe("in the next turn", () => {
    const question = { role: "user", content: [{ type: "text", text: "List the files" }] };
    const bashCall = { type: "tool_use", id: "toolu_1", name: "bash", input: { command: "ls" } };
    const bashResult = {
      role: "user",
      content: [{ type: "tool_result", tool_use_id: "toolu_1", content: "a.txt" }],
    };
    const searchCall = {
      type: "server_tool_use",
      id: "srvtoolu_1",
      name: "tool_search_tool_regex",
      input: { query: "list" },
    };
    const searchResult = {
      type: "tool_search_tool_result",
      tool_use_id: "srvtoolu_1",
      content: {
        type: "tool_search_tool_search_result",
        tool_references: [{ type: "tool_reference", tool_name: "list_files" }],
      },
    };
    const deferredCall = { type: "tool_use", id: "toolu_1", name: "list_files", input: {} };
    const assistant = (...content) => ({ role: "assistant", content });

    const searchAfterBash = [question, assistant(bashCall, searchCall, searchResult), bashResult];
    const onlySearch = [question, assistant(searchCall, searchResult), question];

    const messagesSentTo = async (target, messages) => {
      const toolFields = { tools: [bash, toolSearch, deferred], messages };
      const sent = await bodySentTo(target, toolFields, messagesClient);
      return sent.messages.map(({ role, content }) => ({
        role,
        content: content.map(withoutCacheMarker),
      }));
    };

    it.each([
      ["a bash call", [question, assistant(bashCall), bashResult]],
      [
        "a tool search before the call it led to",
        [question, assistant(searchCall, searchResult, deferredCall), bashResult],
      ],
      ["a tool search after a bash call", searchAfterBash],
      ["a turn of only a tool search", onlySearch],
    ])("keep the blocks of %s for Anthropic", async (_label, messages) => {
      expect(await messagesSentTo(anthropic, messages)).toEqual(messages);
    });

    it.each([
      ["an Anthropic-compatible provider", anthropicCompatible],
      ["GLM", glm],
    ])("leave out a tool search for %s", async (_label, target) => {
      expect(await messagesSentTo(target, searchAfterBash)).toEqual([
        question,
        assistant(bashCall),
        bashResult,
      ]);
      expect(await messagesSentTo(target, onlySearch)).toEqual([
        { role: "user", content: [...question.content, ...question.content] },
      ]);
    });

    describe("after another provider ran a tool of its own", () => {
      const foreignCall = {
        type: "server_tool_use",
        id: "call_1",
        name: "analyze_image",
        input: {},
      };
      const foreignResult = { type: "tool_result", tool_use_id: "call_1", content: "A cat" };
      const foreignSearchResult = { ...searchResult, tool_use_id: "call_1" };
      const merged = { role: "user", content: [...question.content, ...question.content] };

      it.each([
        [
          "a call after a bash call",
          [question, assistant(bashCall, foreignCall, foreignSearchResult), bashResult],
          [question, assistant(bashCall), bashResult],
        ],
        ["a turn of only a call", [question, assistant(foreignCall), question], [merged]],
        [
          "a turn of only a call that is not in a list",
          [question, { role: "assistant", content: foreignCall }, question],
          [merged],
        ],
        ["a turn of only a result", [question, assistant(foreignSearchResult), question], [merged]],
        [
          "a call beside Anthropic's own search",
          [question, assistant(foreignCall, searchCall, searchResult), question],
          onlySearch,
        ],
        [
          "a call whose result is in the client's turn",
          [
            question,
            assistant(bashCall, foreignCall),
            { role: "user", content: [...bashResult.content, foreignResult] },
          ],
          [question, assistant(bashCall), bashResult],
        ],
      ])("reach Anthropic without %s", async (_label, messages, accepted) => {
        expect(await messagesSentTo(anthropic, messages)).toEqual(accepted);
      });
    });

    it("leave out an MCP call after a bash call for Anthropic", async () => {
      const mcpCall = { type: "mcp_tool_use", id: "mcptoolu_1", name: "find", server_name: "crm" };
      const mcpResult = { type: "mcp_tool_result", tool_use_id: "mcptoolu_1", content: [] };
      const messages = [question, assistant(bashCall, mcpCall, mcpResult), bashResult];
      expect(await messagesSentTo(anthropic, messages)).toEqual([
        question,
        assistant(bashCall),
        bashResult,
      ]);
    });
  });
});

it.each([
  { type: "web_search_preview" },
  { type: "web_search_preview_2025_03_11" },
  { type: "namespace", name: "crm", tools: [] },
])("A chat client's $type is left out for Anthropic, which would refuse it", async (openaiTool) => {
  const chatTools = [openaiTool, { type: "function", function: listFiles }];
  const sent = await toolsSentTo(anthropic, chatTools, chatClient);
  expect(sent.map((tool) => tool.name)).toEqual(["list_files"]);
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
