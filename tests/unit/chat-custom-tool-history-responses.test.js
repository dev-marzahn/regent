import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const MARK = "Declared by the client";
const INPUT = '*** Begin Patch\n+ "quoted"';
const FUNCTION_ARGUMENTS = JSON.stringify({ input: INPUT });
const LONG_NAME = `mcp__${"files".repeat(28)}__patch`;
const LONG_ID = `call_${"a".repeat(80)}`;

const topLevel = (name) => ({ type: "custom", name, description: MARK });
const nested = (name) => ({ type: "custom", custom: { name, description: MARK } });
const chatFunction = (name) => ({
  type: "function",
  function: { name, description: MARK, parameters: { type: "object", properties: {} } },
});

const customCall = (id, name = "patch") => ({ id, type: "custom", custom: { name, input: INPUT } });
const lookupCall = (id) => ({
  id,
  type: "function",
  function: { name: "lookup", arguments: '{"query":"x"}' },
});
const turn = (...tool_calls) => ({ role: "assistant", content: null, tool_calls });
const result = (tool_call_id, content) => ({ role: "tool", tool_call_id, content });

const sentCustomCall = (call_id, name = "patch") => ({
  type: "custom_tool_call",
  call_id,
  name,
  input: INPUT,
});
const sentCustomResult = (call_id, output) => ({
  type: "custom_tool_call_output",
  call_id,
  output,
});
const sentFunctionCall = (call_id, name = "patch", args = FUNCTION_ARGUMENTS) => ({
  type: "function_call",
  call_id,
  name,
  arguments: args,
});
const sentLookupCall = (call_id) => sentFunctionCall(call_id, "lookup", '{"query":"x"}');
const sentFunctionResult = (call_id, output) => ({ type: "function_call_output", call_id, output });

const CODEX = { provider: "codex", model: "gpt-5.4" };
const TAKE_CUSTOM_TOOLS = [
  ["Codex", CODEX],
  ["Copilot's /responses", { provider: "github", model: "gpt-5.5" }],
  ["an OpenAI model on Zed", { provider: "zed", model: "gpt-5.5" }],
];
const TAKE_ONLY_FUNCTIONS = [
  ["Grok CLI", { provider: "grok-cli", model: "grok-4.5" }],
  ["OpenCode Free", { provider: "opencode", model: "muse-spark-1.3-contributor-free" }],
  ["OpenCode Zen", { provider: "opencode-zen", model: "muse-spark-1.3-contributor-free" }],
  ["OpenCode Go", { provider: "opencode-go", model: "muse-spark-1.3-contributor" }],
];

const COMPLETED = {
  type: "response.completed",
  response: { id: "resp_1", status: "completed", output: [] },
};

function provider(url) {
  const { pathname } = new URL(url);
  if (pathname === "/client/llm_tokens") return Response.json({ token: "invented" });
  if (pathname === "/models") {
    return Response.json({ models: [{ id: "gpt-5.5", provider: "open_ai" }] });
  }
  if (pathname === "/completions") return new Response(JSON.stringify({ event: COMPLETED }));
  if (pathname === "/chat/completions") {
    return new Response("The requested model is not supported", { status: 400 });
  }
  return new Response(`data: ${JSON.stringify(COMPLETED)}\n\n`, {
    headers: { "content-type": "text/event-stream" },
  });
}

async function send(upstream, messages, tools) {
  const body = {
    model: upstream.model,
    stream: true,
    messages: [
      { role: "user", content: "Fix it" },
      ...messages,
      { role: "user", content: "Go on" },
    ],
    ...(tools && { tools }),
  };
  const asSent = structuredClone(body);
  const { response } = await handleChatCore({
    body,
    modelInfo: upstream,
    credentials: {
      apiKey: "sk-invented",
      accessToken: "invented",
      copilotToken: "invented",
      copilotTokenExpiresAt: 4e9,
      providerSpecificData: { userId: "invented", organizationId: "invented" },
    },
    sourceFormatOverride: "openai",
    clientRawRequest: { endpoint: "/v1/chat/completions", body, headers: {} },
    connectionId: "test-connection",
  });
  await response.text();
  expect(body).toEqual(asSent);

  const lastBody = JSON.parse(providerFetch.mock.lastCall[1].body);
  const { input, tools: declared = [] } = lastBody.provider_request ?? lastBody;
  return {
    history: input.filter((item) => /_call(_output)?$/.test(item.type)),
    declaredNames: (declared ?? [])
      .filter((tool) => tool.description?.startsWith(MARK))
      .map((tool) => tool.name),
  };
}

beforeEach(() => {
  providerFetch.mockReset();
  providerFetch.mockImplementation(async (url) => provider(url));
});

const CHAT = [turn(customCall("call_1")), result("call_1", "patched")];

describe.each(TAKE_CUSTOM_TOOLS)("a chat client's earlier custom call on %s", (_, upstream) => {
  it.each([
    ["with a top-level name", [topLevel("patch")]],
    ["in the nested shape", [nested("patch")]],
    ["not at all, beside another tool", [chatFunction("lookup")]],
    ["not at all, without any tools", undefined],
  ])("stays a custom call when the tool is declared %s", async (_, tools) => {
    const { history } = await send(upstream, CHAT, tools);

    expect(history).toEqual([sentCustomCall("call_1"), sentCustomResult("call_1", "patched")]);
  });

  it("is a function call when the request declares a function of that name", async () => {
    const { history } = await send(upstream, CHAT, [chatFunction("patch")]);

    expect(history).toEqual([sentFunctionCall("call_1"), sentFunctionResult("call_1", "patched")]);
  });

  it.each([
    ["with a top-level name", topLevel],
    ["in the nested shape", nested],
  ])("carries the shortened name of a tool declared %s", async (_, declare) => {
    const messages = [turn(customCall("call_1", LONG_NAME)), result("call_1", "patched")];

    const { history, declaredNames } = await send(upstream, messages, [declare(LONG_NAME)]);

    const [sentName] = declaredNames;
    expect(sentName).toHaveLength(128);
    expect(history).toEqual([
      sentCustomCall("call_1", sentName),
      sentCustomResult("call_1", "patched"),
    ]);
  });
});

describe.each(TAKE_ONLY_FUNCTIONS)("a chat client's earlier custom call on %s", (_, upstream) => {
  it.each([
    ["with a top-level name", [topLevel("patch")]],
    ["in the nested shape", [nested("patch")]],
    ["as a function", [chatFunction("patch")]],
    ["not at all", undefined],
  ])("is a function call when the tool is declared %s", async (_, tools) => {
    const { history } = await send(upstream, CHAT, tools);

    expect(history).toEqual([sentFunctionCall("call_1"), sentFunctionResult("call_1", "patched")]);
  });

  it("carries the shortened name the tool is sent under", async () => {
    const messages = [turn(customCall("call_1", LONG_NAME)), result("call_1", "patched")];

    const { history, declaredNames } = await send(upstream, messages, [nested(LONG_NAME)]);

    const [sentName] = declaredNames;
    expect(sentName).toHaveLength(128);
    expect(history).toEqual([
      sentFunctionCall("call_1", sentName),
      sentFunctionResult("call_1", "patched"),
    ]);
  });
});

const TOOLS = [nested("patch"), chatFunction("lookup")];

describe.each([
  ["no input", { name: "patch" }],
  ["a null input", { name: "patch", input: null }],
])("an earlier custom call with %s", (_, custom) => {
  const messages = [turn({ id: "call_1", type: "custom", custom }), result("call_1", "patched")];

  it("has an empty input as a custom call", async () => {
    const { history } = await send(CODEX, messages, TOOLS);

    expect(history).toEqual([
      { ...sentCustomCall("call_1"), input: "" },
      sentCustomResult("call_1", "patched"),
    ]);
  });

  it("has an empty input as a function call", async () => {
    const { history } = await send(CODEX, messages, [chatFunction("patch")]);

    expect(history).toEqual([
      sentFunctionCall("call_1", "patch", '{"input":""}'),
      sentFunctionResult("call_1", "patched"),
    ]);
  });
});

it("mixed calls keep their order, and each result goes with its own call", async () => {
  const clampedId = LONG_ID.slice(0, 64);
  const messages = [
    turn(lookupCall("call_1"), customCall(LONG_ID), lookupCall("call_3")),
    result("call_3", "third"),
    result(LONG_ID, "second"),
    result("call_1", "first"),
  ];

  const { history } = await send(CODEX, messages, TOOLS);

  expect(history).toEqual([
    sentLookupCall("call_1"),
    sentCustomCall(clampedId),
    sentLookupCall("call_3"),
    sentFunctionResult("call_3", "third"),
    sentCustomResult(clampedId, "second"),
    sentFunctionResult("call_1", "first"),
  ]);
});

it("a function call that reuses the id of an earlier custom call gets a function's result", async () => {
  const messages = [...CHAT, turn(lookupCall("call_1")), result("call_1", "found")];

  const { history } = await send(CODEX, messages, TOOLS);

  expect(history).toEqual([
    sentCustomCall("call_1"),
    sentCustomResult("call_1", "patched"),
    sentLookupCall("call_1"),
    sentFunctionResult("call_1", "found"),
  ]);
});

it.each([
  ["no custom field", {}],
  ["a null custom field", { custom: null }],
  ["no name", { custom: { input: INPUT } }],
  ["a blank name", { custom: { name: " ", input: INPUT } }],
  ["a name that is not text", { custom: { name: 7, input: INPUT } }],
])("a custom call with %s is left out", async (_, fields) => {
  const messages = [
    turn({ id: "call_1", type: "custom", ...fields }, lookupCall("call_2")),
    result("call_1", "patched"),
    result("call_2", "found"),
  ];

  const { history } = await send(CODEX, messages, TOOLS);

  expect(history).toEqual([
    sentLookupCall("call_2"),
    sentFunctionResult("call_1", "patched"),
    sentFunctionResult("call_2", "found"),
  ]);
});
