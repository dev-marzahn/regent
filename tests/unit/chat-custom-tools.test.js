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
const { translateRequest } = await import("../../open-sse/translator/index.js");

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

const geminiCall = (name = NAME) => {
  const functionCall = { name, args: { input: INPUT } };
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
      projectId: "invented-project",
      copilotToken: "invented",
      copilotTokenExpiresAt: 4e9,
      providerSpecificData: {
        userId: "invented",
        organizationId: "invented",
        projectId: "invented-project",
      },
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

const nested = ({ type, ...custom }) => ({ type, custom });

const wholeOrStreamed = (whole, streamed) => (stream, name) =>
  stream ? streamed(name) : whole(name);
const geminiReply = wholeOrStreamed(
  (name) => Response.json(geminiCall(name)[0]),
  (name) => events(geminiCall(name)),
);
const wrappedGeminiCall = () => geminiCall().map((response) => ({ response }));
const wrappedGeminiReply = wholeOrStreamed(
  () => Response.json(wrappedGeminiCall()[0]),
  () => events(wrappedGeminiCall()),
);
const claudeReply = wholeOrStreamed(
  () =>
    Response.json({
      id: "msg_1",
      type: "message",
      role: "assistant",
      content: [{ type: "tool_use", id: "toolu_1", name: NAME, input: { input: INPUT } }],
      stop_reason: "tool_use",
      usage: { input_tokens: 1, output_tokens: 1 },
    }),
  () => events(claudeCall()),
);
const jsonLines = (list) =>
  new Response(list.map((item) => `${JSON.stringify(item)}\n`).join(""), {
    headers: { "content-type": "application/x-ndjson" },
  });
const ollamaCall = () => ({
  model: "gpt-oss:20b",
  message: {
    role: "assistant",
    content: "",
    tool_calls: [{ function: { name: NAME, arguments: { input: INPUT } } }],
  },
  done: true,
  done_reason: "stop",
});
const ollamaReply = wholeOrStreamed(
  () => Response.json(ollamaCall()),
  () =>
    jsonLines([
      { ...ollamaCall(), done: false },
      { done: true, done_reason: "stop" },
    ]),
);
const commandCodeReply = () =>
  jsonLines([
    { type: "tool-call", toolCallId: "call_1", toolName: NAME, input: { input: INPUT } },
    { type: "finish", finishReason: "tool-calls" },
  ]);
const kiroReply = () =>
  kiroResponse([
    kiroFrame("toolUseEvent", { toolUseId: "call_1", name: NAME, input: { input: INPUT } }),
    kiroFrame("metadataEvent", { stopReason: "tool_use" }),
  ]);

const claudeTools = ({ tools, tool_choice }) => ({
  declared: tools.map(({ input_schema: parameters, ...tool }) => ({ ...tool, parameters })),
  forced: tool_choice?.name,
});
const ollamaTools = ({ tools, tool_choice }) => ({
  declared: tools.map((tool) => tool.function),
  forced: tool_choice?.function.name,
});
const kiroTools = ({ conversationState, tool_choice }) => {
  const { tools } = conversationState.currentMessage.userInputMessage.userInputMessageContext;
  return {
    declared: tools.map(({ toolSpecification: { inputSchema, ...tool } }) => ({
      ...tool,
      parameters: inputSchema.json,
    })),
    forced: tool_choice,
  };
};
const cloudCodeTools = ({ request }) => geminiFunctions(request);
const commandCodeTools = ({ params }) => claudeTools(params);

describe.each([
  ["Gemini", { provider: "gemini", model: "gemini-2.5-flash" }, geminiReply, geminiFunctions],
  [
    "Gemini CLI",
    { provider: "gemini-cli", model: "gemini-3.1-pro-preview" },
    wrappedGeminiReply,
    cloudCodeTools,
  ],
  ["Vertex", { provider: "vertex", model: "gemini-2.5-flash" }, geminiReply, geminiFunctions],
  [
    "Antigravity",
    { provider: "antigravity", model: "gemini-4-carbon-low" },
    wrappedGeminiReply,
    cloudCodeTools,
  ],
  [
    "Claude on Antigravity",
    { provider: "antigravity", model: "claude-opus-5-5" },
    wrappedGeminiReply,
    cloudCodeTools,
  ],
  ["Claude", { provider: "anthropic", model: "claude-opus-5" }, claudeReply, claudeTools, NAME],
  ["Kiro", { provider: "kiro", model: "claude-opus-5.5" }, kiroReply, kiroTools],
  ["Ollama", { provider: "ollama", model: "gpt-oss:20b" }, ollamaReply, ollamaTools, NAME],
  [
    "CommandCode",
    { provider: "commandcode", model: "deepseek/deepseek-v4-pro" },
    commandCodeReply,
    commandCodeTools,
  ],
])(
  "a chat client's custom tool in %s's own format",
  (_, upstream, reply, readTools, sentChoice) => {
    it.each([
      ["with a top-level name", DESCRIBED, `Applies a patch\n\nlark\n${GRAMMAR}`],
      ["with a top-level name and no description", UNDESCRIBED, `lark\n${GRAMMAR}`],
      ["in the nested shape", nested(DESCRIBED), `Applies a patch\n\nlark\n${GRAMMAR}`],
      ["in the nested shape without a description", nested(UNDESCRIBED), `lark\n${GRAMMAR}`],
    ])("is a function with an input when declared %s", async (_, tool, description) => {
      for (const [stream, tool_choice] of [
        [true, { type: "custom", name: NAME }],
        [false, { type: "custom", custom: { name: NAME } }],
      ]) {
        providerFetch.mockImplementation(async () => reply(stream));

        const calls = await ask(upstream, [tool], { tool_choice, stream });

        expect(calls.map((call) => call.function)).toEqual([
          { name: NAME, arguments: FUNCTION_ARGUMENTS },
        ]);
        const sent = JSON.parse(providerFetch.mock.calls.at(-1)[1].body);
        const { declared, forced } = readTools(sent);
        expect(declared).toHaveLength(1);
        expect(declared[0]).toMatchObject({ name: NAME, description });
        expect(declared[0]).not.toHaveProperty("format");
        expect(declared[0].parameters.properties.input.type.toLowerCase()).toBe("string");
        expect(declared[0].parameters.required).toEqual(["input"]);
        expect(forced).toBe(sentChoice);
      }
    });
  },
);

it.each([
  ["streamed", true],
  ["as a whole reply", false],
])(
  "a nested custom tool with a name Gemini refuses is called by that name, %s",
  async (_, stream) => {
    const name = "my patch/v1";
    const declaredNames = [];
    providerFetch.mockImplementation(async (_url, { body }) => {
      const [declared] = geminiFunctions(JSON.parse(body)).declared;
      declaredNames.push(declared.name);
      return geminiReply(stream, declared.name);
    });

    const calls = await ask(
      { provider: "gemini", model: "gemini-2.5-flash" },
      [nested({ ...DESCRIBED, name })],
      { stream },
    );

    expect(declaredNames).toEqual([expect.stringMatching(/^[a-zA-Z_][\w.:-]{0,63}$/)]);
    expect(calls.map((call) => call.function)).toEqual([{ name, arguments: FUNCTION_ARGUMENTS }]);
  },
);

it("Claude on Copilot gets a custom tool in the nested shape as a function", async () => {
  await ask({ provider: "github", model: "claude-opus-5" }, [nested(DESCRIBED)], {
    tool_choice: { type: "custom", custom: { name: NAME } },
  });

  const { declared, forced } = claudeFunctions(sentBodies().at(-1));
  expect(declared).toEqual([
    {
      name: NAME,
      description: `Applies a patch\n\nlark\n${GRAMMAR}`,
      parameters: inputParameters,
    },
  ]);
  expect(forced).toBe(NAME);
});

describe("a nested custom tool on Zed", () => {
  const PATCH_CALL = { id: "call_1", type: "custom", custom: { name: NAME, input: INPUT } };
  const HISTORY = [
    { role: "user", content: "Fix it" },
    { role: "assistant", content: null, tool_calls: [PATCH_CALL] },
    { role: "tool", tool_call_id: "call_1", content: "patched" },
    { role: "user", content: "Thanks" },
  ];
  const askZed = (model, name = NAME) =>
    ask({ provider: "zed", model }, [nested({ ...DESCRIBED, name })], {
      messages: structuredClone(HISTORY),
      tool_choice: { type: "custom", custom: { name } },
    });
  const description = `Applies a patch\n\nlark\n${GRAMMAR}`;

  it("reaches Claude models as a function, with the forced choice and the earlier call", async () => {
    const calls = await askZed("claude-opus-5");

    const [sent] = sentBodies();
    expect(claudeFunctions(sent)).toEqual({
      declared: [{ name: NAME, description, parameters: inputParameters }],
      forced: NAME,
    });
    expect(sent.messages.flatMap((message) => message.content)).toEqual([
      { type: "text", text: "Fix it" },
      expect.objectContaining({
        type: "tool_use",
        id: "call_1",
        name: NAME,
        input: { input: INPUT },
      }),
      expect.objectContaining({ type: "tool_result", tool_use_id: "call_1", content: "patched" }),
      expect.objectContaining({ type: "text", text: "Thanks" }),
    ]);
    expect(calls.map((call) => call.function)).toEqual([
      { name: NAME, arguments: FUNCTION_ARGUMENTS },
    ]);
  });

  it("reaches Gemini models as a function, with the earlier call", async () => {
    await askZed("gemini-2.5-flash");

    const [sent] = sentBodies();
    expect(geminiFunctions(sent).declared).toEqual([
      expect.objectContaining({ name: NAME, description }),
    ]);
    const parts = sent.contents.flatMap((content) => content.parts);
    expect(parts.flatMap((part) => part.functionCall ?? [])).toEqual([
      { id: "call_1", name: NAME, args: { input: INPUT } },
    ]);
    expect(parts.flatMap((part) => part.functionResponse ?? [])).toEqual([
      { id: "call_1", name: NAME, response: { result: { result: "patched" } } },
    ]);
  });

  it("is called by the client's name when Gemini refuses that name", async () => {
    const name = "my patch/v1";
    providerFetch.mockImplementation(async (url, options) => {
      if (new URL(url).pathname !== "/completions") return provider(url, options);
      const { provider_request } = JSON.parse(options.body);
      const [declared] = geminiFunctions(provider_request).declared;
      expect(declared.name).not.toBe(name);
      const [event] = geminiCall(declared.name);
      return new Response(`${JSON.stringify({ event })}\n[DONE]`);
    });

    const calls = await askZed("gemini-2.5-flash", name);

    expect(calls.map((call) => call.function)).toEqual([{ name, arguments: FUNCTION_ARGUMENTS }]);
  });

  it("reaches xAI models as the client sent it, earlier call included", async () => {
    await askZed("grok-4.5");

    const [sent] = sentBodies();
    expect(sent.tools).toEqual([nested(DESCRIBED)]);
    expect(sent.tool_choice).toEqual({ type: "custom", custom: { name: NAME } });
    expect(sent.messages).toEqual(HISTORY);
  });
});

const WEB_SEARCH = { type: "web_search_20250305", name: "web_search" };
const requestWith = (tools, tool_choice) => ({
  messages: [{ role: "user", content: "Fix it" }],
  tools,
  tool_choice,
});

it.each([
  ["a top-level name", DESCRIBED],
  ["the nested shape", nested(DESCRIBED)],
])("Cursor gets a custom tool with %s as a function, without a tool choice", (_, tool) => {
  const request = requestWith([tool], { type: "custom", name: NAME });

  const sent = translateRequest("openai", "cursor", "default", request);

  const description = `Applies a patch\n\nlark\n${GRAMMAR}`;
  expect(sent.tools).toEqual([
    { type: "function", function: { name: NAME, description, parameters: inputParameters } },
  ]);
  expect(sent).not.toHaveProperty("tool_choice");
});

it.each([
  "gemini",
  "gemini-cli",
  "vertex",
  "antigravity",
  "claude",
  "kiro",
  "ollama",
  "commandcode",
  "cursor",
])("a request sent in the %s format leaves the client's tools as declared", (format) => {
  const request = requestWith([DESCRIBED, nested(DESCRIBED), WEB_SEARCH], {
    type: "custom",
    custom: { name: NAME },
  });
  const { tools, tool_choice } = structuredClone(request);

  translateRequest("openai", format, "claude-opus-5-5", request);

  expect(request.tools).toEqual(tools);
  expect(request.tool_choice).toEqual(tool_choice);
});

it("a chat request's function and Claude tools reach Claude as before", () => {
  const input_schema = { type: "object", properties: { query: { type: "string" } } };
  const find = { name: "find", description: "Find it" };
  const lookup = { type: "custom", name: "lookup", input_schema };
  const tools = [
    { type: "function", function: { ...find, parameters: input_schema } },
    lookup,
    WEB_SEARCH,
  ];
  const tool_choice = { type: "tool", name: "lookup" };

  const sent = translateRequest(
    "openai",
    "claude",
    "claude-opus-5",
    requestWith(tools, tool_choice),
    true,
    null,
    "claude",
  );

  expect(sent.tools).toEqual([
    { ...find, input_schema },
    lookup,
    { ...WEB_SEARCH, cache_control: expect.any(Object) },
  ]);
  expect(sent.tool_choice).toEqual(tool_choice);
});
