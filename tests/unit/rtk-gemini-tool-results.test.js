import { describe, expect, it } from "vite-plus/test";
import { compressMessages } from "../../open-sse/rtk/index.js";
import { translateRequest } from "../../open-sse/translator/index.js";

const LONG = [
  ...Array.from({ length: 60 }, (_, n) => `   Compiling crate_${n} v0.1.${n}`),
  "    Finished dev in 12.3s",
].join("\n");
const SHORT = "Compiled 60 packages\n    Finished dev in 12.3s";

function conversation(response, name = "run_shell_command") {
  return {
    systemInstruction: { parts: [{ text: LONG }] },
    contents: [
      { role: "user", parts: [{ text: LONG }] },
      {
        role: "model",
        parts: [
          { thought: true, text: LONG },
          { functionCall: { id: "call_1", name, args: { script: LONG } }, thoughtSignature: "s" },
        ],
      },
      {
        role: "user",
        parts: [
          { functionResponse: { id: "call_1", name, response } },
          { text: LONG },
          { inlineData: { mimeType: "image/png", data: "aGk=" } },
        ],
      },
    ],
  };
}

function afterRtk(body, originalNames) {
  const sent = structuredClone(body);
  compressMessages(sent, true, originalNames);
  return sent;
}

const functionCall = (name) => ({
  role: "assistant",
  tool_calls: [{ id: "call_1", type: "function", function: { name, arguments: "{}" } }],
});
const toolUseBlock = (name) => ({
  role: "assistant",
  content: [{ type: "tool_use", id: "call_1", name, input: {} }],
});

function chat(call, tools) {
  return {
    messages: [
      { role: "user", content: "go on" },
      call,
      { role: "tool", tool_call_id: "call_1", content: LONG },
    ],
    tools,
  };
}

function translatedToolResult({ format, model, body }) {
  const { _toolNameMap, ...translated } = translateRequest("openai", format, model, body);
  const sent = afterRtk(translated, _toolNameMap);
  return (sent.request ?? sent).contents
    .flatMap(({ parts }) => parts)
    .find((part) => part.functionResponse).functionResponse;
}

describe("RTK on a Gemini request", () => {
  it.each([
    ["output", (text) => ({ output: text, exitCode: 0 })],
    ["result", (text) => ({ result: text })],
    ["a nested result", (text) => ({ result: { result: text } })],
    ["output beside a type", (text) => ({ type: "shell", output: text })],
    ["a nested result with a type", (text) => ({ result: { type: "result", result: text } })],
    ["content", (text) => ({ content: text })],
    ["a nested text", (text) => ({ result: { text } })],
    [
      "MCP content",
      (text) => ({ result: { content: [{ type: "text", text }, { type: "image" }] } }),
    ],
    ["a list of text blocks", (text) => ({ result: [{ type: "text", text }] })],
    ["a list of Responses text blocks", (text) => ({ result: [{ type: "input_text", text }] })],
    ["a list of strings", (text) => ({ result: [null, text] })],
    ["an empty error", (text) => ({ output: text, error: null })],
  ])("shrinks only the tool result when it is under %s", (_shape, response) => {
    expect(afterRtk(conversation(response(LONG)))).toEqual(conversation(response(SHORT)));
  });

  it("shrinks the tool result inside a Cloud Code envelope", () => {
    const envelope = (text) => ({ project: "p", request: conversation({ output: text }) });
    expect(afterRtk(envelope(LONG))).toEqual(envelope(SHORT));
  });

  it.each([
    ["an error message", { error: LONG }],
    ["output beside an error", { output: LONG, error: "exit code 101" }],
    ["a failed MCP call", { result: { content: [{ type: "text", text: LONG }], isError: true } }],
  ])("leaves %s whole", (_kind, response) => {
    const body = conversation(response);
    expect(afterRtk(body)).toEqual(body);
  });

  it("leaves a file read whole", () => {
    const read = conversation({ output: LONG }, "read_file");
    expect(afterRtk(read)).toEqual(read);
  });

  describe.each([
    { format: "gemini", model: "gemini-2.5-flash", call: functionCall },
    { format: "gemini-cli", model: "gemini-2.5-flash", call: functionCall },
    { format: "vertex", model: "gemini-2.5-flash", call: functionCall },
    { format: "antigravity", model: "gemini-3.8-flash", call: functionCall },
    { format: "antigravity", model: "claude-sonnet-4-6", call: functionCall },
    { format: "antigravity", model: "claude-sonnet-4-6", call: toolUseBlock },
  ])("translated from a $call.name for $model on $format", ({ format, model, call }) => {
    const toolResult = (name, tools) =>
      translatedToolResult({ format, model, body: chat(call(name), tools) });

    it.each([
      ["with a character Gemini refuses", "files/read"],
      ["over 64 characters", `mcp__${"files".repeat(14)}__read_file`],
    ])("leaves a file read whole under a name %s, declared or not", (_kind, name) => {
      const declared = [{ type: "function", function: { name, parameters: { type: "object" } } }];
      for (const tools of [undefined, declared]) {
        const sent = toolResult(name, tools);
        expect(sent.name).not.toBe(name);
        expect(JSON.stringify(sent.response)).toContain(JSON.stringify(LONG));
      }
    });

    it("shrinks the result of another renamed tool", () => {
      const { response } = toolResult("files/build");
      expect(JSON.stringify(response)).toContain(JSON.stringify(SHORT));
    });
  });

  it.each([
    ["contents that aren't a list", { contents: { parts: LONG } }],
    ["empty turns and parts", { contents: [null, {}, { parts: LONG }, { parts: [null, LONG] }] }],
    ["a tool result without a response", conversation(undefined)],
    [
      "unknown response values",
      conversation({ output: 7, stdout: LONG, result: [null, { type: "resource", text: LONG }] }),
    ],
  ])("sends %s unchanged", (_kind, body) => {
    expect(afterRtk(body)).toEqual(body);
  });
});
