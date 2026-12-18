import { describe, it, expect } from "vite-plus/test";

import { translateResponse, initState } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

function translate(events) {
  const state = initState(FORMATS.OPENAI);
  const out = [];
  for (const event of events) {
    const chunks = translateResponse(FORMATS.CLAUDE, FORMATS.OPENAI, event, state);
    for (const chunk of chunks ?? []) out.push(JSON.parse(JSON.stringify(chunk)));
  }
  return out;
}

function argumentsByIndex(chunks) {
  const args = new Map();
  for (const chunk of chunks) {
    for (const call of chunk?.choices?.[0]?.delta?.tool_calls ?? []) {
      const fragment = call.function?.arguments;
      if (typeof fragment === "string") args.set(call.index, (args.get(call.index) ?? "") + fragment);
    }
  }
  return args;
}

const start = { type: "message_start", message: { id: "msg_1", model: "claude-opus-5-5", usage: { input_tokens: 10 } } };
const toolStart = (index, id, name) => ({
  type: "content_block_start",
  index,
  content_block: { type: "tool_use", id, name, input: {} },
});
const json = (index, partial_json) => ({ type: "content_block_delta", index, delta: { type: "input_json_delta", partial_json } });
const stop = (index) => ({ type: "content_block_stop", index });
const end = [
  { type: "message_delta", delta: { stop_reason: "tool_use" }, usage: { output_tokens: 5 } },
  { type: "message_stop" },
];

describe("claude→openai stream: tool calls with no input", () => {
  it("closes a tool call that streamed no input with arguments {}", () => {
    const args = argumentsByIndex(translate([start, toolStart(0, "toolu_1", "ping"), stop(0), ...end]));

    expect(args.get(0)).toBe("{}");
    expect(JSON.parse(args.get(0))).toEqual({});
  });

  it("leaves a tool call that streamed input unchanged", () => {
    const args = argumentsByIndex(
      translate([start, toolStart(0, "toolu_1", "read"), json(0, '{"path":'), json(0, '"a.txt"}'), stop(0), ...end]),
    );

    expect(args.get(0)).toBe('{"path":"a.txt"}');
  });

  it("fixes only the empty call when a turn has both kinds", () => {
    const args = argumentsByIndex(
      translate([
        start,
        toolStart(0, "toolu_1", "ping"),
        stop(0),
        toolStart(1, "toolu_2", "read"),
        json(1, '{"path":"a.txt"}'),
        stop(1),
        ...end,
      ]),
    );

    expect(args.get(0)).toBe("{}");
    expect(args.get(1)).toBe('{"path":"a.txt"}');
  });
});
