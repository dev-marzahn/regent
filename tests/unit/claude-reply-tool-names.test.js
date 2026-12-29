import { describe, expect, it, vi } from "vite-plus/test";
import { handleNonStreamingResponse } from "../../open-sse/handlers/chatCore/nonStreamingHandler.js";
import { handleStreamingResponse } from "../../open-sse/handlers/chatCore/streamingHandler.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { createStreamController } from "../../open-sse/utils/streamHandler.js";

vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);

const CLIENT_FORMATS = [
  FORMATS.CLAUDE,
  FORMATS.OPENAI,
  FORMATS.OPENAI_RESPONSES,
  FORMATS.ANTIGRAVITY,
];
const RENAMED = new Map([
  ["lookup_ide", "lookup"],
  ["x_ide", "x"],
  ["x_ide_ide", "x_ide"],
]);

const MODEL = "claude-opus-5-5";
const MESSAGES = [{ role: "user", content: "hi" }];
const CUSTOM_TOOLS = [
  { type: "custom", name: "x_ide" },
  { type: "custom", name: "x" },
];
const REQUESTS = {
  [FORMATS.CLAUDE]: { messages: MESSAGES, tools: [...CUSTOM_TOOLS, { name: "lookup" }] },
  [FORMATS.OPENAI]: {
    messages: MESSAGES,
    tools: [...CUSTOM_TOOLS, { type: "function", function: { name: "lookup" } }],
  },
  [FORMATS.OPENAI_RESPONSES]: {
    input: "hi",
    tools: [...CUSTOM_TOOLS, { type: "function", name: "lookup" }],
  },
  [FORMATS.ANTIGRAVITY]: {
    request: {
      contents: [{ role: "user", parts: [{ text: "hi" }] }],
      tools: [{ functionDeclarations: [{ name: "x_ide" }, { name: "x" }, { name: "lookup" }] }],
    },
  },
};

const MESSAGE_START = `data: {"type":"message_start","message":{"id":"msg_1","model":"${MODEL}","content":[]}}`;
const MESSAGE_END = [
  'data: {"type":"message_delta","delta":{"stop_reason":"tool_use"},"usage":{"output_tokens":9}}',
  'data: {"type":"message_stop"}',
];

const toolCall = (name, index) => [
  `data: {"type":"content_block_start","index":${index},"content_block":{"type":"tool_use","id":"toolu_${index}","name":"${name}","input":{}}}`,
  `data: {"type":"content_block_stop","index":${index}}`,
];

const requestToClaudeCode = (sourceFormat, body, model = MODEL) =>
  translateRequest(
    sourceFormat,
    FORMATS.CLAUDE,
    model,
    body,
    true,
    { accessToken: "sk-ant-oat01-invented" },
    "claude",
  );

function sentToClaudeCode(sourceFormat) {
  const { tools, _toolNameMap } = requestToClaudeCode(sourceFormat, REQUESTS[sourceFormat]);
  return { names: tools.slice(0, 3).map(({ name }) => name), toolNameMap: _toolNameMap };
}

async function streamToClient(
  lines,
  { sourceFormat, provider = "claude", toolNameMap = RENAMED, ending = "\n\n" },
) {
  const { response } = await handleStreamingResponse({
    providerResponse: new Response(`${lines.join("\n\n")}${ending}`, {
      headers: { "Content-Type": "text/event-stream" },
    }),
    provider,
    model: MODEL,
    sourceFormat,
    targetFormat: FORMATS.CLAUDE,
    body: { messages: [{ role: "user", content: "hi" }] },
    stream: true,
    requestStartTime: Date.now(),
    streamController: createStreamController({ provider, model: MODEL }),
    redact: (value) => value,
    toolNameMap,
  });
  return response.text();
}

function namesIn(jsonTexts) {
  const names = new Set();
  for (const text of jsonTexts) {
    JSON.parse(text, (key, value) => {
      if (key === "name") names.add(value);
      return value;
    });
  }
  return [...names];
}

const namesInStream = (received) =>
  namesIn(Array.from(received.matchAll(/^data: (\{.*)$/gm), ([, json]) => json));

async function namesAtClient(sentNames, options) {
  const lines = [MESSAGE_START, ...sentNames.flatMap(toolCall), ...MESSAGE_END];
  return namesInStream(await streamToClient(lines, options));
}

async function wholeReply(
  content,
  { sourceFormat, provider = "claude", toolNameMap = RENAMED, customToolNames },
) {
  const { response } = await handleNonStreamingResponse({
    providerResponse: Response.json({ id: "msg_1", type: "message", model: MODEL, content }),
    provider,
    model: MODEL,
    sourceFormat,
    targetFormat: FORMATS.CLAUDE,
    body: { messages: [{ role: "user", content: "hi" }] },
    stream: false,
    requestStartTime: Date.now(),
    toolNameMap,
    customToolNames,
    reqLogger: { logProviderResponse() {}, logConvertedResponse() {} },
    appendLog() {},
    trackDone() {},
    redact: (value) => value,
  });
  return response.text();
}

async function namesInWholeReply(sentNames, options) {
  const content = sentNames.map((name, index) => ({
    type: "tool_use",
    id: `toolu_${index}`,
    name,
    input: {},
  }));
  return namesIn([await wholeReply(content, options)]);
}

describe.each(CLIENT_FORMATS)("tool names from Claude Code to a %s client", (sourceFormat) => {
  it("are the client's own, also for a tool missing from the request's names", async () => {
    const names = await namesAtClient(["lookup_ide", "Bash", "missing_ide"], { sourceFormat });

    expect(names).toEqual(["lookup", "Bash", "missing"]);
  });

  it("tell a tool from another whose name only adds the suffix", async () => {
    const sentNames = ["x_ide_ide", "x_ide"];

    expect(await namesAtClient(sentNames, { sourceFormat })).toEqual(["x_ide", "x"]);
    expect(await namesInWholeReply(sentNames, { sourceFormat })).toEqual(["x_ide", "x"]);
  });

  it("are the ones the client declared, also for a custom tool that really ends in _ide", async () => {
    const { names, toolNameMap } = sentToClaudeCode(sourceFormat);
    const declared = ["x_ide", "x", "lookup"];

    expect(await namesAtClient(names, { sourceFormat, toolNameMap })).toEqual(declared);
    expect(await namesInWholeReply(names, { sourceFormat, toolNameMap })).toEqual(declared);
  });

  it.each([
    ["the request had no names to change", { toolNameMap: null }],
    ["the request changed no name", { toolNameMap: new Map([["Bash", "Bash"]]) }],
    [
      "another provider answered a request with no names to change",
      { provider: "minimax", toolNameMap: null },
    ],
    [
      "another provider sent them",
      { provider: "opencode", toolNameMap: new Map([["read_client", "read"]]) },
    ],
  ])("keep a real _ide ending when %s", async (_, options) => {
    const received = { sourceFormat, ...options };

    expect(await namesAtClient(["real_ide"], received)).toEqual(["real_ide"]);
    expect(await namesInWholeReply(["real_ide"], received)).toEqual(["real_ide"]);
  });
});

describe("a Claude client's tools of type custom", () => {
  const MODEL_THAT_TAKES_A_FORCED_TOOL = "claude-opus-4-8";
  const shell = { type: "custom", name: "shell", input_schema: { type: "object" } };
  const bash = {
    type: "custom",
    name: "Bash",
    description: "Runs a command on the client",
    input_schema: { type: "object", properties: { command: { type: "string" } } },
  };
  const anthropicTools = [
    { type: "bash_20250124", name: "bash" },
    { type: "text_editor_20250728", name: "edit_ide" },
  ];
  const calledTools = ["shell", "Bash", "bash", "gone"];
  const sentRequest = () =>
    requestToClaudeCode(
      FORMATS.CLAUDE,
      {
        tools: [shell, bash, ...anthropicTools],
        tool_choice: { type: "tool", name: "shell" },
        messages: [
          ...MESSAGES,
          {
            role: "assistant",
            content: calledTools.map((name) => ({ type: "tool_use", id: name, name, input: {} })),
          },
          {
            role: "user",
            content: calledTools.map((name) => ({
              type: "tool_result",
              tool_use_id: name,
              content: [{ type: "tool_reference", tool_name: name }],
            })),
          },
        ],
      },
      MODEL_THAT_TAKES_A_FORCED_TOOL,
    );

  it("are renamed everywhere in the request, and no other tool's past calls are", () => {
    const { tools, tool_choice, messages } = sentRequest();
    const [, { content: calls }, { content: results }] = messages;
    const sentNames = ["shell_ide", "Bash", "bash", "gone"];

    expect(tools[0]).toMatchObject({ type: "custom", name: "shell_ide" });
    expect(tool_choice).toEqual({ type: "tool", name: "shell_ide" });
    expect(calls.map(({ name }) => name)).toEqual(sentNames);
    expect(results.map(({ content }) => content[0].tool_name)).toEqual(sentNames);
  });

  it("replace the Claude Code tool of the same name", () => {
    const { tools } = sentRequest();

    expect(tools.filter(({ name }) => name === "Bash")).toEqual([bash]);
  });

  it("come back under the client's names, beside an Anthropic tool that ends in _ide", async () => {
    const { tools, _toolNameMap: toolNameMap } = sentRequest();
    const sentNames = tools.slice(0, 4).map(({ name }) => name);
    const options = { sourceFormat: FORMATS.CLAUDE, toolNameMap };
    const declared = ["shell", "Bash", "bash", "edit_ide"];

    expect(sentNames).toEqual(["shell_ide", "Bash", "bash", "edit_ide"]);
    expect(await namesAtClient(sentNames, options)).toEqual(declared);
    expect(await namesInWholeReply(sentNames, options)).toEqual(declared);
  });
});

const RENAMED_FOR_OPENCODE = new Map([
  ["read_client", "read"],
  ["run_command", "open_terminal"],
]);

it.each([FORMATS.CLAUDE, FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES])(
  "a %s client gets its own tool names in a whole reply from OpenCode",
  async (sourceFormat) => {
    const names = await namesInWholeReply(["read_client", "run_command", "open_ide"], {
      sourceFormat,
      provider: "opencode",
      toolNameMap: RENAMED_FOR_OPENCODE,
    });

    expect(names).toEqual(["read", "open_terminal", "open_ide"]);
  },
);

it("a Responses client gets a renamed custom tool's call as a custom tool call in a whole reply", async () => {
  const content = [
    { type: "tool_use", id: "toolu_0", name: "run_command", input: { input: "ls" } },
  ];

  const reply = await wholeReply(content, {
    sourceFormat: FORMATS.OPENAI_RESPONSES,
    provider: "opencode",
    toolNameMap: RENAMED_FOR_OPENCODE,
    customToolNames: new Set(["open_terminal"]),
  });

  expect(JSON.parse(reply).output).toEqual([
    expect.objectContaining({ type: "custom_tool_call", name: "open_terminal", input: "ls" }),
  ]);
});

it.each([FORMATS.CLAUDE, FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES])(
  "a %s client gets its own tool name from a last line without a newline",
  async (sourceFormat) => {
    const [toolStart] = toolCall("lookup_ide", 0);

    const received = await streamToClient([MESSAGE_START, toolStart], { sourceFormat, ending: "" });

    expect(namesInStream(received)).toEqual(["lookup"]);
  },
);

it("a Claude client gets every line without a renamed tool exactly as Claude Code wrote it", async () => {
  const lines = [
    MESSAGE_START,
    'data: {"type": "content_block_start", "index": 0, "content_block": {"type": "text", "text": "gr\\u00fc\\u00dfe"}}',
    'data: {"type": "content_block_start", "index": 1, "content_block": {"type": "tool_use", "name": "Bash", "input": {"n": 1.0}}}',
    'data: {"type": "content_block_start", "index": 2, "content_block": {"type": "server_tool_use", "name": "lookup_ide"}}',
    'data: {"type": "content_block_start", "index": 3, "content_block": {"type": "tool_use", "name": 5}}',
    'data: {"type": "content_block_start", "content_block": "unreadable"}',
    ...MESSAGE_END,
  ];

  const received = await streamToClient(lines, { sourceFormat: FORMATS.CLAUDE });

  expect(received).toBe(`${lines.join("\n\n")}\n\ndata: [DONE]\n\n`);
});
