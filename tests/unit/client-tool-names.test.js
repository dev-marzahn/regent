import { EventEmitter } from "node:events";
import { readFileSync } from "node:fs";
import * as fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const providerFetch = vi.fn();
const spawn = vi.fn();
vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => providerFetch(...args),
}));
vi.mock("node:child_process", async (importOriginal) => ({
  ...(await importOriginal()),
  spawn: (...args) => spawn(...args),
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { openaiToGeminiRequest } =
  await import("../../open-sse/translator/request/openai-to-gemini.js");

const PROGRAM = 'return await tools.shell({ command: "pwd" });\n';
const ARGS = { input: PROGRAM };
const parameters = { type: "object", properties: { input: { type: "string" } } };

const chatTool = (name) => ({ type: "function", function: { name, parameters } });
const customTool = (name) => ({ type: "custom", name, description: "Run a program" });
const functionTool = (name) => ({ type: "function", name, parameters });

const CHAT = {
  format: "openai",
  endpoint: "/v1/chat/completions",
  request: (names) => ({
    messages: [{ role: "user", content: "Run pwd" }],
    tools: names.map(chatTool),
  }),
  wholeCalls: (reply) => reply.choices[0].message.tool_calls,
  streamedCalls: (events) => {
    const calls = [];
    for (const { choices } of events) {
      for (const { index, ...part } of choices?.[0]?.delta?.tool_calls ?? []) {
        const call = (calls[index] ??= { ...part, function: { ...part.function, arguments: "" } });
        call.function.arguments += part.function.arguments ?? "";
      }
    }
    return calls;
  },
  call: (name) => ({ function: { name, arguments: JSON.stringify(ARGS) } }),
  earlierCall: (name) => ({
    messages: [
      { role: "user", content: "Run pwd" },
      { role: "assistant", tool_calls: [{ id: "call_0", type: "function", ...CHAT.call(name) }] },
      { role: "tool", tool_call_id: "call_0", content: "/srv" },
    ],
  }),
};
const CLAUDE = {
  format: "claude",
  endpoint: "/v1/messages",
  request: (names) => ({
    max_tokens: 100,
    messages: [{ role: "user", content: "Run pwd" }],
    tools: names.map((name) => ({ name, input_schema: parameters })),
  }),
  wholeCalls: (reply) => reply.content.filter(({ type }) => type === "tool_use"),
  streamedCalls: (events) =>
    events.map((event) => event.content_block).filter((block) => block?.type === "tool_use"),
  call: (name) => ({ name }),
  earlierCall: (name) => ({
    messages: [
      { role: "user", content: "Run pwd" },
      { role: "assistant", content: [{ type: "tool_use", id: "call_0", name, input: ARGS }] },
      { role: "user", content: [{ type: "tool_result", tool_use_id: "call_0", content: "/srv" }] },
    ],
  }),
};
const isCall = (item) => /^(custom_tool|function)_call$/.test(item?.type);
const RESPONSES = {
  format: "openai-responses",
  endpoint: "/v1/responses",
  request: (names) => ({ input: "Run pwd", tools: names.map(functionTool) }),
  wholeCalls: (reply) => reply.output.filter(isCall),
  streamedCalls: (events) =>
    events
      .filter(({ type }) => type === "response.output_item.done")
      .map(({ item }) => item)
      .filter(isCall),
  call: (name) => ({ type: "function_call", name, arguments: JSON.stringify(ARGS) }),
  earlierCall: (name) => ({
    input: [
      { role: "user", content: "Run pwd" },
      { ...RESPONSES.call(name), call_id: "call_0" },
      { type: "function_call_output", call_id: "call_0", output: "/srv" },
    ],
  }),
};
const CUSTOM = {
  ...RESPONSES,
  request: (names) => ({ input: "Run pwd", tools: names.map(customTool) }),
  call: (name) => ({ type: "custom_tool_call", name, input: PROGRAM }),
  earlierCall: (name) => ({
    input: [
      { role: "user", content: "Run pwd" },
      { ...CUSTOM.call(name), call_id: "call_0" },
      { type: "custom_tool_call_output", call_id: "call_0", output: "/srv" },
    ],
  }),
};

const replyText = (client, { provider, model }, request, stream) =>
  replyToBody(client, provider, { model, stream, ...request });

async function replyToBody(client, provider, body) {
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider, model: body.model },
    credentials: {
      apiKey: "sk-invented",
      accessToken: "invented",
      projectId: "invented",
      providerSpecificData: {
        projectId: "invented",
        userId: "invented",
        organizationId: "invented",
      },
    },
    sourceFormatOverride: client.format,
    clientRawRequest: { endpoint: client.endpoint, body, headers: {} },
    connectionId: "test-connection",
  });
  return response.text();
}

async function ask(client, upstream, request, stream) {
  const text = await replyText(client, upstream, request, stream);
  if (!stream) return client.wholeCalls(JSON.parse(text));
  const events = [...text.matchAll(/^data: (\{.+)$/gm)].map(([, data]) => JSON.parse(data));
  return client.streamedCalls(events);
}

function eventStream(events) {
  const frames = events.map((event) => {
    const name = event.type ? `event: ${event.type}\n` : "";
    return `${name}data: ${JSON.stringify(event)}\n\n`;
  });
  return new Response(frames.join(""), { headers: { "content-type": "text/event-stream" } });
}

const lastSent = () => JSON.parse(providerFetch.mock.lastCall[1].body);

beforeEach(() => {
  providerFetch.mockReset();
  spawn.mockReset();
});

const geminiRequest = (sent) => sent.request ?? sent.provider_request ?? sent;
const declaredToGemini = (sent) =>
  geminiRequest(sent).tools[0].functionDeclarations.map(({ name }) => name);

function geminiReply(url, parts, wrap = (response) => response) {
  if (!url.includes("stream")) {
    return Response.json(
      wrap({ candidates: [{ content: { role: "model", parts }, finishReason: "STOP" }] }),
    );
  }
  return eventStream(geminiEvents(parts).map(wrap));
}

const geminiEvents = (parts) => [
  ...parts.map((part) => ({ candidates: [{ content: { role: "model", parts: [part] } }] })),
  { candidates: [{ finishReason: "STOP" }] },
];

const callEachTool = (sent) =>
  declaredToGemini(sent).map((name) => ({ functionCall: { name, args: ARGS } }));

function geminiCallingEachTool(url, { body }) {
  const sent = JSON.parse(body);
  return geminiReply(url, callEachTool(sent), (response) =>
    sent.request ? { response } : response,
  );
}

function zedCallingEachTool(url, { body }) {
  if (url.endsWith("/client/llm_tokens")) return Response.json({ token: "invented" });
  if (url.endsWith("/models")) {
    return Response.json({ models: [{ id: "gemini-2.5-flash", provider: "google" }] });
  }
  const lines = geminiEvents(callEachTool(JSON.parse(body))).map((event) =>
    JSON.stringify({ event }),
  );
  return new Response([...lines, "[DONE]"].join("\n"));
}

const LONG = "read_the_whole_project_".repeat(4);
const NAMES = ["my tool", "my_tool", "my-tool", "7zip", `${LONG}a`, `${LONG}b`, "搜索", "検索"];
const GEMINI_NAME = /^[a-zA-Z_][a-zA-Z0-9_.:-]{0,63}$/;
const GEMINI = { provider: "gemini", model: "gemini-2.5-flash" };

describe.each([
  ["Gemini", GEMINI],
  ["Gemini CLI", { provider: "gemini-cli", model: "gemini-3.1-pro-preview" }],
  ["Vertex", { provider: "vertex", model: "gemini-2.5-flash" }],
  ["Antigravity", { provider: "antigravity", model: "gemini-4-carbon-low" }],
  ["Claude on Antigravity", { provider: "antigravity", model: "claude-opus-4-6-thinking" }],
  ["Gemini on Zed", { provider: "zed", model: "gemini-2.5-flash" }, zedCallingEachTool],
])("tools whose names %s refuses", (_, upstream, callingEachTool = geminiCallingEachTool) => {
  beforeEach(() => {
    providerFetch.mockImplementation(async (...args) => callingEachTool(...args));
  });

  it.each([
    ["a chat client", CHAT],
    ["a Claude client", CLAUDE],
    ["a Responses client", RESPONSES],
    ["a Responses client's custom tools", CUSTOM],
  ])("come back to %s under their own names and kinds", async (_, client) => {
    const calls = NAMES.map((name) => expect.objectContaining(client.call(name)));

    expect(await ask(client, upstream, client.request(NAMES), false)).toEqual(calls);
    expect(await ask(client, upstream, client.request(NAMES), true)).toEqual(calls);

    const declared = declaredToGemini(lastSent());
    expect(new Set(declared).size).toBe(NAMES.length);
    expect(declared.every((name) => GEMINI_NAME.test(name))).toBe(true);
    expect(JSON.stringify(lastSent())).not.toContain("_toolNameMap");
  });

  it.each([
    ["whole", false],
    ["streamed", true],
  ])("come back in %s replies under call ids that Claude takes too", async (_, stream) => {
    const calls = await ask(CLAUDE, upstream, CLAUDE.request(NAMES), stream);

    expect(calls.filter(({ id }) => !/^[a-zA-Z0-9_-]+$/.test(id))).toEqual([]);
    expect(new Set(calls.map(({ id }) => id)).size).toBe(NAMES.length);
  });

  it("are named in earlier calls as they are declared, apart from undeclared ones", async () => {
    const earlier = ["my tool", "my_tool", "my!tool"];
    const messages = [
      { role: "user", content: "Run pwd" },
      {
        role: "assistant",
        content: null,
        tool_calls: earlier.map((name, index) => ({
          id: `call_${index}`,
          type: "function",
          function: { name, arguments: "{}" },
        })),
      },
      ...earlier.map((_, index) => ({
        role: "tool",
        tool_call_id: `call_${index}`,
        content: "/srv",
      })),
    ];

    await ask(CHAT, upstream, { messages, tools: ["my tool", "my_tool"].map(chatTool) }, false);

    const sent = lastSent();
    const parts = geminiRequest(sent).contents.flatMap((turn) => turn.parts);
    const called = parts.flatMap(({ functionCall }) => functionCall?.name ?? []);
    const answered = parts.flatMap(({ functionResponse }) => functionResponse?.name ?? []);
    expect(called.slice(0, 2)).toEqual(declaredToGemini(sent));
    expect(new Set(called).size).toBe(earlier.length);
    expect(answered).toEqual(called);
  });
});

describe.each([
  ["chat", CHAT],
  ["Claude", CLAUDE],
  ["Responses", RESPONSES],
])("a Gemini reply with a nameless call for a %s client", (_, client) => {
  it.each([
    ["whole", false],
    ["streamed", true],
  ])("still brings its text and its named call when %s", async (_, stream) => {
    const nameless = { functionCall: { args: {} } };
    const named = { functionCall: { name: "search", args: ARGS } };
    providerFetch.mockImplementation(async (url) =>
      geminiReply(url, [{ text: "Looking it up" }, nameless, named]),
    );

    const text = await replyText(client, GEMINI, client.request(["search"]), stream);

    expect(text).toContain("Looking it up");
    expect(text).toContain('"name":"search"');
  });
});

it("a tool is sent to Gemini under one valid name of its own, whatever tools come with it", async () => {
  const declare = (names) => {
    const { tools, _toolNameMap } = openaiToGeminiRequest(
      GEMINI.model,
      { messages: [], tools: names.map(chatTool) },
      false,
    );
    return { sent: tools[0].functionDeclarations.map(({ name }) => name), map: _toolNameMap };
  };
  const toolName = fc.oneof(
    fc.string({ minLength: 1, maxLength: 80 }),
    fc.stringMatching(/^[a_ .]{1,3}$/),
  );

  await fc.assert(
    fc.property(fc.uniqueArray(toolName, { minLength: 1, maxLength: 8 }), (names) => {
      const { sent, map } = declare(names);

      expect(sent.every((name) => GEMINI_NAME.test(name))).toBe(true);
      expect(sent.map((name) => map?.get(name) ?? name)).toEqual(names);
      expect(names.flatMap((name) => declare([name]).sent)).toEqual(sent);
    }),
  );
});

const GROK = { provider: "grok-cli", model: "grok-4.5" };
const CODEX = { provider: "codex", model: "gpt-5.5" };

const declaredByClient = ({ tools }) =>
  tools
    .flatMap((tool) => (tool.type === "namespace" ? tool.tools : tool))
    .filter((tool) => tool.type === "custom" || tool.parameters.properties.input);

const callsToEachTool = (sent) =>
  declaredByClient(sent).map(({ type, name }) =>
    (type === "custom" ? CUSTOM : RESPONSES).call(name),
  );
const earlierCallsAgain = (sent) => sent.input.filter(isCall);

const responsesWith =
  (callsFor) =>
  (url, { body }) => {
    if (url.endsWith("/chat/completions")) {
      return new Response("The requested model is not supported", { status: 400 });
    }
    const output = callsFor(JSON.parse(body)).map((call, index) => ({
      ...call,
      id: `item_${index}`,
      call_id: `call_${index}`,
    }));
    return eventStream([
      ...output.flatMap((item, output_index) => [
        { type: "response.output_item.added", output_index, item },
        { type: "response.output_item.done", output_index, item },
      ]),
      { type: "response.completed", response: { id: "resp_1", status: "completed", output } },
    ]);
  };
const responsesCallingEachTool = responsesWith(callsToEachTool);
const responsesRepeatingEarlierCalls = responsesWith(earlierCallsAgain);

const PROVIDERS_SENT_A_NAMESPACE_AS_A_FUNCTION = [
  ["OpenCode Free", { provider: "opencode", model: "muse-spark-1.2-contributor-free" }],
  ["OpenCode Zen", { provider: "opencode-zen", model: "muse-spark-1.2-contributor-free" }],
  ["OpenCode Go", { provider: "opencode-go", model: "muse-spark-1.3-contributor" }],
];
const RESPONSES_PROVIDERS = [
  ["Grok CLI", GROK],
  ["Codex", CODEX],
  ...PROVIDERS_SENT_A_NAMESPACE_AS_A_FUNCTION,
  ["a GPT model on OpenCode Zen", { provider: "opencode-zen", model: "gpt-5.5" }],
];
const RESPONSES_PROVIDERS_AND_COPILOT = [
  ...RESPONSES_PROVIDERS,
  ["GitHub Copilot", { provider: "github", model: "gpt-5.5" }],
];
const LONG_NAMES = ["a", "b"].map((end) => "open_terminal_".padEnd(140, "n") + end);

describe.each(RESPONSES_PROVIDERS_AND_COPILOT)(
  "two tools on %s whose long names differ only at the end",
  (_, upstream) => {
    beforeEach(() => {
      providerFetch.mockImplementation(async (...args) => responsesCallingEachTool(...args));
    });

    it.each([
      ["a chat client", CHAT],
      ["a Claude client", CLAUDE],
      ["a Responses client", RESPONSES],
      ["a Responses client's custom tools", CUSTOM],
    ])("come back whole to %s, and its earlier call names the declared tool", async (_, client) => {
      const request = { ...client.request(LONG_NAMES), ...client.earlierCall(LONG_NAMES[1]) };
      const calls = LONG_NAMES.map((name) => expect.objectContaining(client.call(name)));

      expect(await ask(client, upstream, request, false)).toEqual(calls);
      expect(await ask(client, upstream, request, true)).toEqual(calls);

      const sent = lastSent();
      const declared = declaredByClient(sent).map(({ name }) => name);
      expect(declared.every((name) => name.length <= 128)).toBe(true);
      expect(sent.input.filter(isCall).map(({ name }) => name)).toEqual([declared[1]]);
      expect(JSON.stringify(sent)).not.toContain("_toolNameMap");
    });

    it("come back whole when a second account answers the request the first one failed", async () => {
      const request = RESPONSES.request(LONG_NAMES);
      providerFetch.mockImplementationOnce(async () => new Response("no quota", { status: 402 }));

      await replyText(RESPONSES, upstream, request, false);

      expect(await ask(RESPONSES, upstream, request, false)).toEqual(
        LONG_NAMES.map((name) => expect.objectContaining(RESPONSES.call(name))),
      );
    });
  },
);

describe.each(RESPONSES_PROVIDERS_AND_COPILOT)("an earlier call on %s", (_, upstream) => {
  it.each([
    ["a chat client", CHAT],
    ["a Claude client", CLAUDE],
    ["a Responses client", RESPONSES],
  ])("gives %s its long name back when no tool declares it", async (_, client) => {
    providerFetch.mockImplementation(async (...args) => responsesRepeatingEarlierCalls(...args));
    const [name] = LONG_NAMES;
    const request = { ...client.request(["search"]), ...client.earlierCall(name) };

    for (const stream of [false, true]) {
      expect(await ask(client, upstream, request, stream)).toEqual([
        expect.objectContaining(client.call(name)),
      ]);
    }
  });

  it.each([
    ["a function", RESPONSES],
    ["a custom tool", CUSTOM],
  ])("leaves the declared name to %s with other spaces around it", async (_, client) => {
    providerFetch.mockImplementation(async (...args) => responsesCallingEachTool(...args));

    for (const declared of ["search", "search ", LONG_NAMES[0]]) {
      const request = { ...client.request([declared]), ...client.earlierCall(` ${declared}`) };
      for (const stream of [false, true]) {
        expect(await ask(client, upstream, request, stream)).toEqual([
          expect.objectContaining(client.call(declared)),
        ]);
      }
    }
  });
});

it.each(PROVIDERS_SENT_A_NAMESPACE_AS_A_FUNCTION)(
  "an earlier call on %s leaves the declared name to a namespace with other spaces around it",
  async (_, upstream) => {
    const callingTheFirstTool = responsesWith(({ tools }) => [RESPONSES.call(tools[0].name)]);
    providerFetch.mockImplementation(async (...args) => callingTheFirstTool(...args));

    for (const declared of ["files", "files ", LONG_NAMES[0]]) {
      const tools = [{ type: "namespace", name: declared, tools: [functionTool("read_it")] }];
      const request = { tools, ...RESPONSES.earlierCall(` ${declared}`) };
      for (const stream of [false, true]) {
        expect(await ask(RESPONSES, upstream, request, stream)).toEqual([
          expect.objectContaining(RESPONSES.call(declared)),
        ]);
      }
    }
  },
);

it.each(RESPONSES_PROVIDERS_AND_COPILOT)(
  "a call on %s to a chat client's nested custom tool comes back like one to a top-level one",
  async (_, upstream) => {
    providerFetch.mockImplementation(async (...args) => responsesCallingEachTool(...args));
    const { messages } = CHAT.request([]);
    const names = ["exec", " run ", ...LONG_NAMES];
    const flat = names.map((name) => ({ type: "custom", name }));
    const nested = names.map((name) => ({ type: "custom", custom: { name } }));

    for (const stream of [false, true]) {
      const calls = await ask(CHAT, upstream, { messages, tools: nested }, stream);
      expect(calls.map((call) => call.function.name)).toEqual(names);
      expect(calls).toEqual(await ask(CHAT, upstream, { messages, tools: flat }, stream));
    }
  },
);

it("long names come back whole when Copilot moves to /responses only after a token refresh", async () => {
  const refusesTheToken = async () => new Response("token expired", { status: 401 });
  const issuesAToken = async () => Response.json({ token: "invented", expires_at: 0 });
  providerFetch
    .mockImplementationOnce(refusesTheToken)
    .mockImplementationOnce(issuesAToken)
    .mockImplementation(async (...args) => responsesCallingEachTool(...args));

  const copilot = { provider: "github", model: "gpt-5.4" };
  const calls = await ask(CHAT, copilot, CHAT.request(LONG_NAMES), false);

  const paths = providerFetch.mock.calls.map(([url]) => new URL(url).pathname);
  expect(paths).toEqual([
    "/chat/completions",
    "/copilot_internal/v2/token",
    "/chat/completions",
    "/responses",
  ]);
  expect(calls).toEqual(LONG_NAMES.map((name) => expect.objectContaining(CHAT.call(name))));
});

it.each([
  ["chat", "kimi-k3", CHAT],
  ["Claude", "claude-opus-5", CLAUDE],
  ["Responses", "gpt-5.5", RESPONSES],
  ["Responses", "muse-spark-1.3-contributor-free", RESPONSES],
])(
  "the tools added for OpenCode Zen stay out of a %s client's request to %s",
  async (_, model, client) => {
    providerFetch.mockImplementation(async () => new Response("no quota", { status: 402 }));
    const body = { model, stream: false, ...client.request(["search"]) };

    await replyToBody(client, "opencode-zen", body);

    expect(lastSent().tools.length).toBeGreaterThan(1);
    expect(body.tools.map((tool) => tool.name ?? tool.function.name)).toEqual(["search"]);
  },
);

it.each([
  ["a chat client", CHAT],
  ["a Claude client", CLAUDE],
  ["a Responses client", RESPONSES],
])("a GPT model on OpenCode Zen gets every tool of %s as a Responses tool", async (_, client) => {
  providerFetch.mockImplementation(async (...args) => responsesCallingEachTool(...args));

  await replyText(
    client,
    { provider: "opencode-zen", model: "gpt-5.5" },
    client.request(["search"]),
    false,
  );

  expect(lastSent().tools).toEqual(
    ["search", "bash", "glob", "grep", "read"].map((name) =>
      expect.objectContaining({ type: "function", name, parameters: expect.any(Object) }),
    ),
  );
});

it("a forced choice reaches Grok CLI when only the declared name has spaces around it", async () => {
  providerFetch.mockImplementation(async (...args) => responsesCallingEachTool(...args));
  const tool_choice = { type: "function", name: "search" };

  await ask(RESPONSES, GROK, { ...RESPONSES.request(["search "]), tool_choice }, false);

  expect(lastSent().tools[0].name).toBe("search");
  expect(lastSent().tool_choice).toEqual(tool_choice);
});

it.each(RESPONSES_PROVIDERS)("a forced long name reaches %s as declared", async (_, upstream) => {
  providerFetch.mockImplementation(async (...args) => responsesCallingEachTool(...args));

  for (const client of [RESPONSES, CUSTOM]) {
    const request = client.request(LONG_NAMES);
    const tool_choice = { type: request.tools[1].type, name: LONG_NAMES[1] };
    await ask(client, upstream, { ...request, tool_choice }, false);

    const { type, name } = declaredByClient(lastSent())[1];
    expect(lastSent().tool_choice).toEqual({ type, name });
  }
});

it("a long name inside a Codex namespace comes back whole, beside its namespace", async () => {
  providerFetch.mockImplementation(async (...args) => responsesCallingEachTool(...args));
  const namespace = { type: "namespace", name: "files", tools: LONG_NAMES.map(functionTool) };

  const calls = await ask(RESPONSES, CODEX, { input: "Run pwd", tools: [namespace] }, true);

  expect(calls).toEqual(LONG_NAMES.map((name) => expect.objectContaining(RESPONSES.call(name))));
  const [sent] = lastSent().tools;
  expect(sent.name).toBe("files");
  expect(sent.tools.every(({ name }) => name.length <= 128)).toBe(true);
});

it("long namespace names that Grok CLI gets as functions are short enough and stay apart", async () => {
  providerFetch.mockImplementation(async (...args) => responsesCallingEachTool(...args));
  const tools = LONG_NAMES.map((name) => ({
    type: "namespace",
    name,
    tools: [functionTool("search")],
  }));

  await replyText(RESPONSES, GROK, { input: "Run pwd", tools }, false);

  const sent = lastSent().tools;
  expect(sent.map(({ type }) => type)).toEqual(["function", "function"]);
  expect(sent.every(({ name }) => name.length <= 128)).toBe(true);
  expect(new Set(sent.map(({ name }) => name)).size).toBe(LONG_NAMES.length);
});

describe("a Responses client on Grok CLI", () => {
  beforeEach(() => {
    providerFetch.mockImplementation(async (...args) => responsesCallingEachTool(...args));
  });

  it.each([
    ["whole", false],
    ["streamed", true],
  ])("gets %s calls back in the kind it declared", async (_, stream) => {
    const tools = [customTool("exec"), functionTool("search")];

    expect(await ask(RESPONSES, GROK, { input: "Run pwd", tools }, stream)).toEqual([
      expect.objectContaining(CUSTOM.call("exec")),
      expect.objectContaining(RESPONSES.call("search")),
    ]);
  });

  it("has its earlier call, the output and a forced choice sent for the declared function", async () => {
    const name = "exec_".padEnd(140, "x");
    const call = { ...CUSTOM.call(name), id: "ctc_call_0", call_id: "call_0" };
    const output = { type: "custom_tool_call_output", call_id: "call_0", output: "/srv/app\n" };

    const [answer] = await ask(
      RESPONSES,
      GROK,
      {
        input: [{ role: "user", content: "Run pwd" }, call, output],
        tools: [customTool(name)],
        tool_choice: { type: "custom", name },
      },
      false,
    );

    const sent = lastSent();
    const [{ name: declared }] = sent.tools;
    expect(declared.length).toBeLessThanOrEqual(128);
    expect(sent.input.slice(1)).toEqual([
      { ...RESPONSES.call(declared), call_id: "call_0" },
      { ...output, type: "function_call_output" },
    ]);
    expect(sent.tool_choice).toEqual({ type: "function", name: declared });
    expect(answer).toMatchObject(CUSTOM.call(name));
  });
});

describe("a chat client on Devin CLI", () => {
  const DEVIN = { provider: "devin-cli", model: "swe-1.6-fast" };
  const TOOLS = ["mcp__server__tool", "x", "mcp_x", "my tool"];
  let prompt;

  function devinCalling(toolIndex) {
    return (_bin, _args, { env }) => {
      const config = JSON.parse(readFileSync(`${env.XDG_CONFIG_HOME}/devin/config.json`, "utf8"));
      const declared = JSON.parse(config.mcpServers.clientTools.env.DEVIN_MCP_TOOLS);
      const child = Object.assign(new EventEmitter(), {
        stdout: new EventEmitter(),
        stderr: new EventEmitter(),
        kill: () => {},
      });
      const send = (message) =>
        child.stdout.emit("data", Buffer.from(`${JSON.stringify(message)}\n`));
      const replies = {
        initialize: () => ({ result: {} }),
        "session/new": () => ({ result: { sessionId: "s1" } }),
        "session/prompt": ({ prompt: [{ text }] }) => {
          prompt = text;
          const title = `Calling ${declared[toolIndex].name} from clientTools`;
          const update = {
            sessionUpdate: "tool_call",
            toolCallId: "call_1",
            title,
            rawInput: ARGS,
          };
          return { method: "session/update", params: { update } };
        },
      };
      child.stdin = Object.assign(new EventEmitter(), {
        write: (line) => {
          const { method, params } = JSON.parse(line);
          send(replies[method](params));
        },
        end: () => {},
      });
      return child;
    };
  }

  it.each(TOOLS.map((name, index) => [name, index]))(
    "gets a call to %s back under that name",
    async (name, index) => {
      spawn.mockImplementation(devinCalling(index));

      expect(await ask(CHAT, DEVIN, CHAT.request(TOOLS), true)).toEqual([
        expect.objectContaining(CHAT.call(name)),
      ]);
    },
  );

  it("has its earlier calls named as the tools are declared", async () => {
    spawn.mockImplementation(devinCalling(0));
    const tool_calls = ["x", "mcp_x"].map((name) => ({ id: name, ...CHAT.call(name) }));
    const request = CHAT.request(TOOLS);

    await ask(
      CHAT,
      DEVIN,
      { ...request, messages: [...request.messages, { role: "assistant", tool_calls }] },
      true,
    );

    expect(prompt).toContain("[Tool call mcp_x id=x]");
    expect(prompt).toContain("[Tool call mcp_mcp_x id=mcp_x]");
  });
});
