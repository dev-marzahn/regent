import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

const NAME = "patch";
const INPUT = "*** Begin Patch";
const FUNCTION_ARGUMENTS = JSON.stringify({ input: INPUT });
const GRAMMAR = "start: /.+/";
const DESCRIBED = {
  type: "custom",
  name: NAME,
  description: "Applies a patch",
  format: { type: "grammar", syntax: "lark", definition: GRAMMAR },
};
const { description: _, ...UNDESCRIBED } = DESCRIBED;
const inputParameters = {
  type: "object",
  properties: { input: { type: "string", description: expect.any(String) } },
  required: ["input"],
  additionalProperties: false,
};

const events = (list) =>
  new Response(list.map((event) => `data: ${JSON.stringify(event)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });

const responsesCall = () => {
  const item = { type: "custom_tool_call", id: "ctc_1", call_id: "call_1", name: NAME };
  return [
    { type: "response.output_item.added", output_index: 0, item: { ...item, input: "" } },
    { type: "response.custom_tool_call_input.delta", item_id: "ctc_1", delta: INPUT },
    { type: "response.output_item.done", output_index: 0, item: { ...item, input: INPUT } },
    { type: "response.completed", response: { id: "resp_1", status: "completed" } },
  ];
};

const chatCall = () => {
  const fn = { name: NAME, arguments: FUNCTION_ARGUMENTS };
  const tool_calls = [{ index: 0, id: "call_1", type: "function", function: fn }];
  return [
    { id: "c1", choices: [{ index: 0, delta: { tool_calls }, finish_reason: "tool_calls" }] },
  ];
};

const claudeCall = () => [
  { type: "message_start", message: { id: "msg_1", role: "assistant", content: [], usage: {} } },
  {
    type: "content_block_start",
    index: 0,
    content_block: { type: "tool_use", id: "toolu_1", name: NAME, input: {} },
  },
  {
    type: "content_block_delta",
    index: 0,
    delta: { type: "input_json_delta", partial_json: FUNCTION_ARGUMENTS },
  },
  { type: "content_block_stop", index: 0 },
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 1 } },
  { type: "message_stop" },
];

const geminiCall = () => {
  const functionCall = { name: NAME, args: { input: INPUT } };
  const content = { role: "model", parts: [{ functionCall }] };
  return [{ candidates: [{ content, finishReason: "STOP" }] }];
};

const ZED_MODELS = [
  { id: "gpt-5.5", provider: "open_ai" },
  { id: "grok-4.5", provider: "x_ai" },
  { id: "claude-opus-5", provider: "anthropic" },
  { id: "gemini-2.5-flash", provider: "google" },
];
const ZED_CALLS = {
  open_ai: responsesCall,
  x_ai: chatCall,
  anthropic: claudeCall,
  google: geminiCall,
};

const isResponsesOnly = (model) => model.startsWith("gpt-5");

function provider(url, { body } = {}) {
  const { pathname } = new URL(url);
  if (pathname === "/client/llm_tokens") return Response.json({ token: "invented" });
  if (pathname === "/models") return Response.json({ models: ZED_MODELS });
  const sent = JSON.parse(body);
  if (pathname === "/completions") {
    const lines = ZED_CALLS[sent.provider]().map((event) => JSON.stringify({ event }));
    return new Response([...lines, "[DONE]"].join("\n"));
  }
  if (pathname === "/responses") return events(responsesCall());
  if (pathname === "/v1/messages") return events(claudeCall());
  return isResponsesOnly(sent.model)
    ? new Response("The requested model is not supported", { status: 400 })
    : events(chatCall());
}

const sentBodies = () =>
  providerFetch.mock.calls.flatMap(([, { body } = {}]) => {
    const sent = body && JSON.parse(body);
    return sent?.provider_request ?? (sent?.tools ? sent : []);
  });

async function ask({ provider, model }, tools, { stream = true, ...request } = {}) {
  providerFetch.mockClear();
  const messages = [{ role: "user", content: "Fix it" }];
  const body = {
    model,
    stream,
    max_tokens: 100,
    messages,
    tools: structuredClone(tools),
    ...request,
  };
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider, model },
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
  const text = await response.text();
  if (!stream) return JSON.parse(text).choices[0].message.tool_calls;
  const deltas = [...text.matchAll(/^data: (\{.+)$/gm)].flatMap(
    ([, data]) => JSON.parse(data).choices?.[0]?.delta?.tool_calls ?? [],
  );
  const [{ index: _, ...call }] = deltas;
  const args = deltas.map((delta) => delta.function.arguments ?? "").join("");
  return [{ ...call, function: { ...call.function, arguments: args } }];
}

beforeEach(() => {
  providerFetch.mockReset();
  providerFetch.mockImplementation(async (...args) => provider(...args));
});

describe("a chat client's custom tool with a top-level name and a description", () => {
  const forced = { tool_choice: { type: "custom", custom: { name: NAME } } };

  it("reaches Copilot's /responses as declared, before and after Regent knows the model", async () => {
    const copilot = { provider: "github", model: "gpt-5.5" };

    await ask(copilot, [DESCRIBED], forced);
    const [chatAttempt, afterRefusal] = sentBodies();
    expect(chatAttempt.tools).toEqual([
      { type: "function", function: expect.objectContaining({ parameters: inputParameters }) },
    ]);

    await ask(copilot, [DESCRIBED], forced);
    const [known, ...more] = sentBodies();
    expect(more).toEqual([]);

    for (const sent of [afterRefusal, known]) {
      expect(sent.tools).toEqual([DESCRIBED]);
      expect(sent.tool_choice).toEqual({ type: "custom", name: NAME });
    }
  });

  it("reaches Zed's OpenAI models as declared", async () => {
    await ask({ provider: "zed", model: "gpt-5.5" }, [DESCRIBED], forced);

    const [sent] = sentBodies();
    expect(sent.tools).toEqual([DESCRIBED]);
    expect(sent.tool_choice).toEqual({ type: "custom", name: NAME });
  });

  it.each([
    ["Copilot's /responses", { provider: "github", model: "gpt-5.5" }],
    ["an OpenAI model on Zed", { provider: "zed", model: "gpt-5.5" }],
  ])("is called on %s like one without a description", async (_, upstream) => {
    for (const stream of [false, true]) {
      const calls = await ask(upstream, [DESCRIBED], { stream });
      expect(calls[0].function).toEqual({ name: NAME, arguments: INPUT });
      expect(calls).toEqual(await ask(upstream, [UNDESCRIBED], { stream }));
    }
  });
});

const chatFunctions = ({ tools, tool_choice }) => ({
  declared: tools.map((tool) => tool.function),
  forced: tool_choice.function.name,
});
const claudeFunctions = ({ tools, tool_choice }) => ({
  declared: tools.map(({ name, description, input_schema }) => ({
    name,
    description,
    parameters: input_schema,
  })),
  forced: tool_choice.name,
});
const geminiFunctions = ({ tools, toolConfig }) => ({
  declared: tools[0].functionDeclarations,
  forced: toolConfig?.functionCallingConfig?.allowedFunctionNames?.[0],
});
const NO_CHOICE = "no tool choice";

describe.each([
  ["a chat provider", { provider: "deepseek", model: "deepseek-v4-pro" }, chatFunctions],
  ["Copilot's chat", { provider: "github", model: "gpt-4.1" }, chatFunctions],
  ["Gemini on Copilot", { provider: "github", model: "gemini-2.5-pro" }, chatFunctions],
  ["Claude on Copilot", { provider: "github", model: "claude-opus-5" }, claudeFunctions],
  ["Grok on Zed", { provider: "zed", model: "grok-4.5" }, chatFunctions],
  ["Claude on Zed", { provider: "zed", model: "claude-opus-5" }, claudeFunctions],
  ["Gemini on Zed", { provider: "zed", model: "gemini-2.5-flash" }, geminiFunctions, NO_CHOICE],
])("a chat client's custom tool on %s", (_, upstream, readFunctions, sentChoice = NAME) => {
  it.each([
    ["with a description", DESCRIBED, `Applies a patch\n\nlark\n${GRAMMAR}`],
    ["without a description", UNDESCRIBED, `lark\n${GRAMMAR}`],
    [
      "with the chat format's grammar",
      {
        ...DESCRIBED,
        format: { type: "grammar", grammar: { syntax: "lark", definition: GRAMMAR } },
      },
      `Applies a patch\n\nlark\n${GRAMMAR}`,
    ],
  ])("is a function with an input when declared %s", async (_, tool, description) => {
    for (const tool_choice of [
      { type: "custom", name: NAME },
      { type: "custom", custom: { name: NAME } },
    ]) {
      const calls = await ask(upstream, [tool], { tool_choice });

      expect(calls[0].function).toEqual({ name: NAME, arguments: FUNCTION_ARGUMENTS });
      const { declared, forced = NO_CHOICE } = readFunctions(sentBodies().at(-1));
      expect(declared).toHaveLength(1);
      expect(declared[0]).toMatchObject({ name: NAME, description });
      expect(declared[0].parameters.properties).toMatchObject({ input: expect.any(Object) });
      expect(declared[0].parameters.required).toEqual(["input"]);
      expect(forced).toBe(sentChoice);
    }
  });
});

const DEEPSEEK = { provider: "deepseek", model: "deepseek-v4-pro" };

it.each([
  ["the chat format", (allowed) => ({ type: "allowed_tools", allowed_tools: allowed })],
  ["the Responses format", (allowed) => ({ type: "allowed_tools", ...allowed })],
])("a choice in %s that allows a custom tool names its function", async (_, choiceOf) => {
  const lookup = { type: "function", function: { name: "lookup", parameters: { type: "object" } } };
  const allowing = (tool) =>
    choiceOf({
      mode: "required",
      tools: [{ type: "function", function: { name: "lookup" } }, tool],
    });

  await ask(DEEPSEEK, [lookup, DESCRIBED], {
    tool_choice: allowing({ type: "custom", name: NAME }),
  });

  const [sent] = sentBodies();
  expect(sent.tool_choice).toEqual(allowing({ type: "function", function: { name: NAME } }));
});

it("a custom tool choice without a list of tools still reaches the provider", async () => {
  const tool_choice = { type: "custom", name: NAME };

  await ask(DEEPSEEK, null, { tool_choice, stream: false });

  expect(providerFetch).toHaveBeenCalledOnce();
  const [, { body }] = providerFetch.mock.calls[0];
  expect(JSON.parse(body).tool_choice).toEqual(tool_choice);
});

it("a chat request's other tools and their choices reach a chat provider as before", async () => {
  const parameters = { type: "object", properties: { query: { type: "string" } } };
  const chatFunction = (name) => ({
    type: "function",
    function: { name, description: "Find it", parameters },
  });
  const nested = { type: "custom", custom: { name: "nested", format: { type: "text" } } };
  const claudeTool = { name: "claude", description: "Find it", input_schema: parameters };
  const declaration = { name: "gemini", description: "Find it", parameters };
  const tools = [
    chatFunction("chat"),
    nested,
    { ...claudeTool, type: "custom" },
    { functionDeclarations: [declaration] },
    DESCRIBED,
  ];
  const tool_choice = { type: "custom", custom: { name: "nested" } };

  await ask({ provider: "deepseek", model: "deepseek-v4-pro" }, tools, { tool_choice });

  const [sent] = sentBodies();
  expect(sent.tools.slice(0, -1)).toEqual([
    chatFunction("chat"),
    nested,
    chatFunction("claude"),
    chatFunction("gemini"),
  ]);
  expect(sent.tool_choice).toEqual(tool_choice);
});
