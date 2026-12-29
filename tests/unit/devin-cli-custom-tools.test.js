import { EventEmitter } from "node:events";
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vite-plus/test";

const { spawn } = vi.hoisted(() => ({ spawn: vi.fn() }));
vi.mock("node:child_process", () => ({ spawn }));

const { DevinCliExecutor } = await import("../../open-sse/executors/devin-cli.js");
const { filterToOpenAIFormat } = await import("../../open-sse/translator/formats/openai.js");

const INPUT = "*** Begin Patch";
const PATCH = { name: "patch", description: "Edits files" };
const PATCH_CALL = `[Tool call mcp_patch id=call_1]\n{"input":"${INPUT}"}`;
const NESTED_PATCH = { type: "custom", custom: PATCH };
const LOOKUP = {
  type: "function",
  function: { name: "lookup", description: "Finds", parameters: { type: "object" } },
};
const customCall = { id: "call_1", type: "custom", custom: { name: "patch", input: INPUT } };
const functionCall = {
  id: "call_1",
  type: "function",
  function: { name: "patch", arguments: JSON.stringify({ input: INPUT }) },
};
const lookupCall = {
  id: "call_2",
  type: "function",
  function: { name: "lookup", arguments: '{"query":"x"}' },
};

const conversation = (...tool_calls) => [
  { role: "user", content: "Fix it" },
  { role: "assistant", content: null, tool_calls },
  ...tool_calls.map(({ id }) => ({
    role: "tool",
    tool_call_id: id,
    content: `result of ${id}`,
  })),
];

function clientToolsServer({ XDG_CONFIG_HOME: folder }) {
  if (!folder) return {};
  const config = fs.readFileSync(path.join(folder, "devin", "config.json"), "utf8");
  const { DEVIN_MCP_TOOLS, DEVIN_MCP_RESULTS = "{}" } =
    JSON.parse(config).mcpServers.clientTools.env;
  return { tools: JSON.parse(DEVIN_MCP_TOOLS), results: JSON.parse(DEVIN_MCP_RESULTS) };
}

const AGENT_STOPPED = { method: "_cognition.ai/agent_stopped", params: {} };

async function askDevin(body, ...updates) {
  const sent = {};
  spawn.mockImplementationOnce((_bin, _args, { env }) => {
    Object.assign(sent, clientToolsServer(env));
    const stdout = new EventEmitter();
    const say = (message) => stdout.emit("data", Buffer.from(`${JSON.stringify(message)}\n`));
    const replies = {
      initialize: () => say({ result: {} }),
      "session/new": () => say({ result: { sessionId: "session" } }),
      "session/prompt": ({ prompt }) => {
        sent.prompt = prompt[0].text;
        [...updates, AGENT_STOPPED].forEach(say);
      },
    };
    const write = (line) => {
      const { method, params } = JSON.parse(line);
      replies[method](params);
    };
    const stdin = Object.assign(new EventEmitter(), { write, end() {} });
    return Object.assign(new EventEmitter(), {
      stdin,
      stdout,
      stderr: new EventEmitter(),
      exitCode: 0,
    });
  });
  const { response } = await new DevinCliExecutor().execute({ model: "swe-1.6", body });
  return { sent, reply: await response.text() };
}

describe("a chat client's custom tools on Devin CLI", () => {
  it.each([
    ["alone", [], [NESTED_PATCH]],
    ["beside a function call", [lookupCall], [NESTED_PATCH, LOOKUP]],
    ["when the request no longer declares tools", [lookupCall], undefined],
  ])("an earlier custom call reads like a function call %s", async (_, otherCalls, tools) => {
    const custom = await askDevin({ messages: conversation(customCall, ...otherCalls), tools });
    const asFunction = await askDevin({
      messages: conversation(functionCall, ...otherCalls),
      tools,
    });

    expect(custom.sent.prompt).toContain(PATCH_CALL);
    expect(custom.sent).toEqual(asFunction.sent);
    if (tools) expect(custom.sent.results.mcp_patch).toBe("result of call_1");
  });

  it("a nested custom tool is offered as the function a top-level one becomes", async () => {
    const messages = [{ role: "user", content: "Fix it" }];
    const nested = await askDevin({ messages, tools: [NESTED_PATCH, LOOKUP] });
    const topLevel = await askDevin(
      filterToOpenAIFormat({ messages, tools: [{ type: "custom", ...PATCH }, LOOKUP] }),
    );

    expect(nested.sent.tools).toEqual(topLevel.sent.tools);
    expect(nested.sent.tools).toEqual([
      {
        name: "mcp_patch",
        description: "Edits files",
        inputSchema: expect.objectContaining({ required: ["input"] }),
      },
      { name: "mcp_lookup", description: "Finds", inputSchema: { type: "object" } },
    ]);
  });

  it("a call to a nested custom tool reaches the client under its own name", async () => {
    const update = {
      sessionUpdate: "tool_call",
      toolCallId: "call_3",
      title: "Calling mcp_patch from clientTools",
      rawInput: { input: INPUT },
    };
    const { reply } = await askDevin(
      { messages: [{ role: "user", content: "Fix it" }], tools: [NESTED_PATCH] },
      { method: "session/update", params: { update } },
    );

    const chunks = [...reply.matchAll(/^data: (\{.*)$/gm)].map(([, chunk]) => JSON.parse(chunk));
    const calls = chunks.flatMap(({ choices }) => choices[0].delta.tool_calls ?? []);
    expect(calls).toEqual([{ ...functionCall, index: 0, id: "call_3" }]);
  });

  it("the client's request is left unchanged for the next account", async () => {
    const body = { messages: conversation(customCall, lookupCall), tools: [NESTED_PATCH, LOOKUP] };
    const original = structuredClone(body);

    await askDevin(body);

    expect(body).toEqual(original);
  });
});
