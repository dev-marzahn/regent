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
const PROGRAM = 'return await tools.shell({ command: "pwd" });\n';
const WRAPPED_PROGRAM = JSON.stringify({ input: PROGRAM });
const parameters = { type: "object", properties: { input: { type: "string" } } };
const customTool = (name) => ({
  type: "custom",
  name,
  description: MARK,
  format: { type: "grammar", syntax: "lark", definition: "start: /.+/" },
});
const functionTool = (name) => ({ type: "function", name, description: MARK, parameters });

const sse = (events) =>
  events
    .map(
      (event, sequence_number) =>
        `event: ${event.type}\ndata: ${JSON.stringify({ ...event, sequence_number })}\n\n`,
    )
    .join("");

function callEvents(call, output_index) {
  const payload = call.type === "custom_tool_call" ? "input" : "arguments";
  const kind =
    call.type === "custom_tool_call" ? "custom_tool_call_input" : "function_call_arguments";
  const event = { item_id: call.id, output_index };
  return [
    { type: "response.output_item.added", output_index, item: { ...call, [payload]: "" } },
    { ...event, type: `response.${kind}.delta`, delta: call[payload].slice(0, 9) },
    { ...event, type: `response.${kind}.delta`, delta: call[payload].slice(9) },
    { ...event, type: `response.${kind}.done`, name: call.name, [payload]: call[payload] },
    { type: "response.output_item.done", output_index, item: call },
  ];
}

const declaredByClient = ({ tools }) =>
  tools.filter(({ description }) => description?.startsWith(MARK));

function replyCallingEachTool(sent) {
  const output = declaredByClient(sent).map(({ type, name }, index) => ({
    ...(type === "custom"
      ? { type: "custom_tool_call", id: `ctc_${index}`, input: PROGRAM }
      : { type: "function_call", id: `fc_${index}`, arguments: WRAPPED_PROGRAM }),
    status: "completed",
    call_id: `call_${index}`,
    name,
  }));
  const response = { id: "resp_1", object: "response", output: [], status: "in_progress" };
  return [
    { type: "response.created", response },
    ...output.flatMap(callEvents),
    { type: "response.completed", response: { ...response, status: "completed", output } },
  ];
}

const inSmallChunks = (text) =>
  new ReadableStream({
    start(controller) {
      const bytes = new TextEncoder().encode(text);
      for (let at = 0; at < bytes.length; at += 50) controller.enqueue(bytes.slice(at, at + 50));
      controller.close();
    },
  });

const streamOf = (text) =>
  new Response(inSmallChunks(text), { headers: { "content-type": "text/event-stream" } });
const streamedReply = (sent) => streamOf(sse(replyCallingEachTool(sent)));
const jsonReply = (sent) => Response.json(replyCallingEachTool(sent).at(-1).response);

const lastSent = () => JSON.parse(providerFetch.mock.lastCall[1].body);

async function ask({ provider, model }, request) {
  const body = { model, input: "Run pwd", ...request };
  const { response } = await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-invented", accessToken: "invented" },
    sourceFormatOverride: "openai-responses",
    clientRawRequest: { endpoint: "/v1/responses", body, headers: {} },
    connectionId: "test-connection",
  });
  return response.text();
}

function readEvents(text) {
  return text
    .split("\n\n")
    .filter((frame) => frame.includes("data: {"))
    .map((frame) => {
      const [, name, json] = frame.trim().match(/^event: (.+)\ndata: (.+)$/);
      const event = JSON.parse(json);
      expect(event.type).toBe(name);
      return event;
    });
}

const customCall = (name, index) => ({
  type: "custom_tool_call",
  id: `ctc_call_${index}`,
  status: "completed",
  call_id: `call_${index}`,
  name,
  input: PROGRAM,
});
const functionCall = (name, index) => ({
  type: "function_call",
  id: `fc_${index}`,
  status: "completed",
  call_id: `call_${index}`,
  name,
  arguments: WRAPPED_PROGRAM,
});

const opencode = { provider: "opencode", model: "muse-spark-1.3-contributor-free" };
const opencodeProviders = [
  ["OpenCode Free", opencode],
  ["OpenCode Zen", { provider: "opencode-zen", model: "muse-spark-1.3-contributor-free" }],
  ["OpenCode Go", { provider: "opencode-go", model: "muse-spark-1.3-contributor" }],
];

beforeEach(() => {
  providerFetch.mockReset();
  providerFetch.mockImplementation(async (_, { body }) => streamedReply(JSON.parse(body)));
});

describe.each(opencodeProviders)("a Responses client on %s", (_, upstream) => {
  const tools = [customTool("exec"), customTool("open_terminal"), functionTool("search_terminal")];
  const calls = [
    customCall("exec", 0),
    customCall("open_terminal", 1),
    functionCall("search_terminal", 2),
  ];

  it("gets each call back by its own kind and name in a whole reply", async () => {
    const text = await ask(upstream, { stream: false, tools });

    expect(JSON.parse(text).output).toEqual(calls);
  });

  it("gets each call back by its own kind and name in every event of a stream", async () => {
    const events = readEvents(await ask(upstream, { stream: true, tools }));

    calls.forEach((call, output_index) => {
      const about = events.filter((event) => event.output_index === output_index);
      const custom = call.type === "custom_tool_call";
      const payload = custom ? "input" : "arguments";
      const kind = custom ? "custom_tool_call_input" : "function_call_arguments";
      const deltas = about.filter(({ type }) => type === `response.${kind}.delta`);
      const [added, done, itemDone] = [
        "response.output_item.added",
        `response.${kind}.done`,
        "response.output_item.done",
      ].map((wanted) => about.find(({ type }) => type === wanted));

      expect(about).toHaveLength(deltas.length + 3);
      expect(added.item).toEqual({ ...call, [payload]: "" });
      expect(deltas.map(({ delta }) => delta).join("")).toBe(call[payload]);
      expect([...deltas, done].map(({ item_id }) => item_id)).toEqual(
        Array(deltas.length + 1).fill(call.id),
      );
      expect(done[payload]).toBe(call[payload]);
      expect(done.name ?? call.name).toBe(call.name);
      expect(itemDone.item).toEqual(call);
    });
    expect(events.at(-1).type).toBe("response.completed");
    expect(events.at(-1).response.output).toEqual(calls);
    const order = events.map(({ sequence_number }) => sequence_number);
    expect(order).toEqual([...new Set(order)].sort((left, right) => left - right));
  });

  it("gets the same calls when the provider answers a stream with JSON", async () => {
    providerFetch.mockImplementation(async (_, { body }) => jsonReply(JSON.parse(body)));

    const events = readEvents(await ask(upstream, { stream: true, tools }));

    expect(events.at(-1).response.output).toEqual(calls);
  });

  it("gets the same events when the stream ends right after its last JSON", async () => {
    const complete = readEvents(await ask(upstream, { stream: true, tools }));
    providerFetch.mockImplementation(async (_, { body }) =>
      streamOf(sse(replyCallingEachTool(JSON.parse(body))).trimEnd()),
    );

    const events = readEvents(await ask(upstream, { stream: true, tools }));

    expect(events).toEqual(complete);
    expect(events.at(-1).response.output).toEqual(calls);
  });

  it("gets back a name longer than the provider takes", async () => {
    const names = ["exec_", "open_terminal_"].map((start) => start.padEnd(140, "x"));

    const text = await ask(upstream, { stream: false, tools: names.map(customTool) });

    expect(declaredByClient(lastSent()).every(({ name }) => name.length <= 128)).toBe(true);
    expect(JSON.parse(text).output).toEqual(names.map(customCall));
  });

  it("sends the provider every part of a tool output that holds text, images and files", async () => {
    const output = [
      { type: "input_text", text: "first" },
      { type: "input_text", text: "second" },
      { type: "input_image", image_url: "data:image/png;base64,AAAA", detail: "low" },
      { type: "input_file", filename: "log.pdf", file_data: "data:application/pdf;base64,AAAA" },
    ];

    await ask(upstream, {
      stream: false,
      tools,
      input: [
        customCall("exec", 0),
        { type: "custom_tool_call_output", call_id: "call_0", output },
      ],
    });

    expect(lastSent().input.at(-1)).toEqual({
      type: "function_call_output",
      call_id: "call_0",
      output,
    });
  });

  it("sends the provider the earlier call and its output as calls of the declared function", async () => {
    const request = {
      stream: false,
      tools,
      input: [
        { type: "message", role: "user", content: [{ type: "input_text", text: "Run pwd" }] },
        customCall("open_terminal", 1),
        { type: "custom_tool_call_output", id: "ctco_1", call_id: "call_1", output: "/srv/app\n" },
      ],
    };
    const before = structuredClone(request);

    await ask(upstream, request);

    const sent = lastSent();
    const [, declared] = declaredByClient(sent);
    expect(declared).toEqual({
      type: "function",
      name: expect.any(String),
      description: `${MARK}\n\nlark\nstart: /.+/`,
      parameters: {
        type: "object",
        properties: { input: { type: "string", description: expect.any(String) } },
        required: ["input"],
        additionalProperties: false,
      },
    });
    expect(sent.input.slice(1)).toEqual([
      {
        type: "function_call",
        call_id: "call_1",
        name: declared.name,
        arguments: WRAPPED_PROGRAM,
      },
      { type: "function_call_output", call_id: "call_1", output: "/srv/app\n" },
    ]);
    expect(JSON.stringify(sent)).not.toMatch(/"custom|customTool/);
    expect(request).toEqual(before);
  });
});

it.each([
  ["opencode", "muse-spark-1.2-contributor-free", "run_command"],
  ["opencode-zen", "muse-spark-1.3-contributor-free", "open_terminal"],
  ["opencode-go", "muse-spark-1.3-contributor", "open_terminal"],
])("allows on %s the functions declared for the tools the client allowed", async (...upstream) => {
  const [provider, model, declaredName] = upstream;
  const allowed = { type: "allowed_tools", mode: "required" };

  await ask(
    { provider, model },
    {
      stream: false,
      tools: [customTool("exec"), customTool("open_terminal")],
      tool_choice: { ...allowed, tools: [{ type: "custom", name: "open_terminal" }] },
    },
  );

  expect(declaredByClient(lastSent())[1].name).toBe(declaredName);
  expect(lastSent().tool_choice).toEqual({
    ...allowed,
    tools: [{ type: "function", name: declaredName }],
  });
});

it("keeps a function call apart from a custom one when events carry no output_index", async () => {
  providerFetch.mockImplementation(async (_, { body }) => {
    const events = replyCallingEachTool(JSON.parse(body));
    return streamOf(sse(events.map((event) => ({ ...event, output_index: undefined }))));
  });

  const events = readEvents(
    await ask(opencode, { stream: true, tools: [customTool("exec"), functionTool("search")] }),
  );

  const kindsAbout = (id) =>
    events.filter(({ item_id }) => item_id === id).map(({ type }) => type.split(".")[1]);
  expect(kindsAbout("ctc_call_0")).toEqual(Array(2).fill("custom_tool_call_input"));
  expect(kindsAbout("fc_1")).toEqual(Array(3).fill("function_call_arguments"));
});

it("keeps the kind of a custom tool when OpenCode's first answer is a retried overload", async () => {
  vi.useFakeTimers();
  try {
    providerFetch.mockImplementationOnce(async () =>
      Response.json({ error: { message: "The inference service is overloaded" } }, { status: 429 }),
    );
    const answer = ask(opencode, { stream: false, tools: [customTool("open_terminal")] });
    await vi.runAllTimersAsync();

    expect(JSON.parse(await answer).output).toEqual([customCall("open_terminal", 0)]);
    expect(providerFetch).toHaveBeenCalledTimes(2);
  } finally {
    vi.useRealTimers();
  }
});

it("restores a renamed function tool in every event when no tool is custom", async () => {
  const text = await ask(opencode, { stream: true, tools: [functionTool("open_terminal")] });

  expect(text).not.toContain("run_command");
  expect(readEvents(text).at(-1).response.output).toEqual([functionCall("open_terminal", 0)]);
});

it("ends a stream that ran out of tokens on response.incomplete", async () => {
  const response = { id: "resp_1", status: "incomplete", output: [] };
  providerFetch.mockImplementation(
    async () =>
      new Response(sse([{ type: "response.incomplete", response }]), {
        headers: { "content-type": "text/event-stream" },
      }),
  );

  const text = await ask(opencode, { stream: true, tools: [customTool("exec")] });

  expect(readEvents(text).map(({ type }) => type)).toEqual(["response.incomplete"]);
});

it("passes odd tools, items and events on instead of failing", async () => {
  const oddLines = "event: response.odd\ndata: null\n\ndata: not json\n\n";
  providerFetch.mockImplementation(
    async (_, { body }) =>
      new Response(oddLines + sse(replyCallingEachTool(JSON.parse(body))), {
        headers: { "content-type": "text/event-stream" },
      }),
  );

  const text = await ask(opencode, {
    stream: true,
    tools: [null, { type: "custom" }, { type: "custom", name: 7 }, customTool("exec")],
    input: ["odd", { type: "additional_tools" }, { type: "custom_tool_call", name: "exec" }],
  });

  expect(text).toContain('"type":"response.completed"');
  expect(text).toContain('"type":"custom_tool_call"');
});

it("declares a custom tool from additional_tools as a function too", async () => {
  const additional = { type: "additional_tools", role: "developer" };
  await ask(opencode, {
    stream: false,
    tools: [customTool("exec")],
    input: [{ ...additional, tools: [customTool("patch")] }, customCall("patch", 0)],
  });

  expect(lastSent().input).toEqual([
    { ...additional, tools: [expect.objectContaining({ type: "function", name: "patch" })] },
    expect.objectContaining({ type: "function_call", name: "patch", arguments: WRAPPED_PROGRAM }),
  ]);
});

it.each([
  ["whole reply", false],
  ["stream", true],
])("leaves Codex's own custom tool calls as they are in a %s", async (_, stream) => {
  const tools = [customTool("exec")];

  const text = await ask({ provider: "codex", model: "gpt-5.5" }, { stream, tools });

  const response = stream ? readEvents(text).at(-1).response : JSON.parse(text);
  expect(declaredByClient(lastSent())).toEqual(tools);
  expect(response.output).toEqual([{ ...customCall("exec", 0), id: "ctc_0" }]);
});
