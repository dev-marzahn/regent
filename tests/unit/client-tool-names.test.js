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
  streamedCalls: (events) => events.flatMap(({ choices }) => choices?.[0]?.delta?.tool_calls ?? []),
  call: (name) => ({ function: { name, arguments: JSON.stringify(ARGS) } }),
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
};
const CUSTOM = {
  ...RESPONSES,
  request: (names) => ({ input: "Run pwd", tools: names.map(customTool) }),
  call: (name) => ({ type: "custom_tool_call", name, input: PROGRAM }),
};

async function replyText(client, { provider, model }, request, stream) {
  const body = { model, stream, ...request };
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider, model },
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

it("a tool is sent to Gemini under one valid name of its own, whatever tools come with it", () => {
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

  fc.assert(
    fc.property(fc.uniqueArray(toolName, { minLength: 1, maxLength: 8 }), (names) => {
      const { sent, map } = declare(names);

      expect(sent.every((name) => GEMINI_NAME.test(name))).toBe(true);
      expect(sent.map((name) => map?.get(name) ?? name)).toEqual(names);
      expect(names.flatMap((name) => declare([name]).sent)).toEqual(sent);
    }),
  );
});

describe("a Responses client on Grok CLI", () => {
  const GROK = { provider: "grok-cli", model: "grok-4.5" };

  function grokCallingEachTool(_, { body }) {
    const output = JSON.parse(body).tools.map(({ name }, index) => ({
      type: "function_call",
      id: `fc_${index}`,
      call_id: `call_${index}`,
      name,
      arguments: JSON.stringify(ARGS),
    }));
    return eventStream([
      ...output.flatMap((item, output_index) => [
        {
          type: "response.output_item.added",
          output_index,
          item: { ...item, arguments: "" },
        },
        { type: "response.output_item.done", output_index, item },
      ]),
      { type: "response.completed", response: { id: "resp_1", status: "completed", output } },
    ]);
  }

  beforeEach(() => {
    providerFetch.mockImplementation(async (...args) => grokCallingEachTool(...args));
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

  it.each([
    ["function", RESPONSES],
    ["custom", CUSTOM],
  ])("keeps two %s tools apart whose long names differ only at the end", async (_, client) => {
    const names = ["a", "b"].map((end) => "n".repeat(140) + end);
    const call_id = "call_0";
    const request = {
      ...client.request(names),
      input: [
        { role: "user", content: "Run pwd" },
        { ...client.call(names[1]), call_id },
      ],
      tool_choice: { type: client.request(names).tools[1].type, name: names[1] },
    };

    const calls = names.map((name) => expect.objectContaining(client.call(name)));
    expect(await ask(client, GROK, request, false)).toEqual(calls);
    expect(await ask(client, GROK, request, true)).toEqual(calls);

    const { tools, input, tool_choice } = lastSent();
    expect(tools.every(({ name }) => name.length <= 128)).toBe(true);
    expect(input[1]).toEqual({ ...RESPONSES.call(tools[1].name), call_id });
    expect(tool_choice).toEqual({ type: "function", name: tools[1].name });
  });

  it("gets a long name back when a second account answers the request the first one failed", async () => {
    const name = "n".repeat(140);
    const request = RESPONSES.request([name]);
    providerFetch.mockImplementationOnce(async () => new Response("no quota", { status: 402 }));

    await replyText(RESPONSES, GROK, request, false);

    expect(await ask(RESPONSES, GROK, request, false)).toEqual([
      expect.objectContaining(RESPONSES.call(name)),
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
      child.stdin = {
        write: (line) => {
          const { method, params } = JSON.parse(line);
          send(replies[method](params));
        },
        end: () => {},
      };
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
