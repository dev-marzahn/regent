import { describe, expect, it } from "vite-plus/test";

import { FORMATS } from "../../open-sse/translator/formats.js";
import { initState, translateResponse } from "../../open-sse/translator/index.js";

const NOTE = "\n[Image left out: this client can't receive images in a streamed reply.]\n";
const IMAGE_DATA = "aW52ZW50ZWQtaW1hZ2U=";
const IMAGE = { inlineData: { mimeType: "image/png", data: IMAGE_DATA } };
const SIGNED_IMAGE = { ...IMAGE, thoughtSignature: "image-signature" };
const CALL = { functionCall: { id: "call-1", name: "search", args: { query: "gates" } } };
const CHAT_USAGE = { prompt_tokens: 3, completion_tokens: 2 };
const thought = (text) => ({ text, thought: true });

const geminiEvents = (parts) => [
  ...parts.map((part) => ({ candidates: [{ content: { parts: [part] } }] })),
  {
    candidates: [{ finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 3, candidatesTokenCount: 2, totalTokenCount: 5 },
  },
];

function stream(clientFormat, providerFormat, chunks) {
  const state = { ...initState(clientFormat), targetFormat: providerFormat };
  return chunks.flatMap((chunk) => translateResponse(providerFormat, clientFormat, chunk, state));
}

const CLAUDE_DELTA_TEXT = {
  thinking_delta: ({ thinking }) => thinking,
  text_delta: ({ text }) => text,
  input_json_delta: ({ partial_json }) => partial_json,
};

function readClaude(events) {
  const blocks = [];
  const open = new Set();
  for (const { type, index, content_block, delta } of events) {
    if (type === "content_block_start") {
      expect(index).toBe(blocks.length);
      blocks.push([content_block.type, ""]);
      open.add(index);
    }
    if (type === "content_block_delta") {
      expect(open).toContain(index);
      blocks[index][1] += CLAUDE_DELTA_TEXT[delta.type](delta);
    }
    if (type === "content_block_stop") open.delete(index);
  }
  expect(open.size).toBe(0);
  expect(events.at(-1).type).toBe("message_stop");
  return blocks;
}

const RESPONSES_KIND = { reasoning: "thinking", message: "text", function_call: "tool_use" };
const RESPONSES_ITEM_TEXT = {
  reasoning: ({ summary }) => summary[0].text,
  message: ({ content }) => content[0].text,
  function_call: ({ arguments: args }) => args,
};

function readResponses(events) {
  const items = [];
  const open = new Set();
  for (const { event, data } of events) {
    const { output_index: index } = data;
    if (event === "response.output_item.added") {
      expect(index).toBe(items.length);
      items.push([RESPONSES_KIND[data.item.type], ""]);
      open.add(index);
    }
    if (event.endsWith(".delta")) {
      expect(open).toContain(index);
      items[index][1] += data.delta;
    }
    if (event === "response.output_item.done") open.delete(index);
  }
  expect(open.size).toBe(0);

  const { event, data } = events.at(-1);
  expect(event).toBe("response.completed");
  const { output } = data.response;
  expect(new Set(output.map(({ id }) => id)).size).toBe(output.length);
  expect(
    output.map((item) => [RESPONSES_KIND[item.type], RESPONSES_ITEM_TEXT[item.type](item)]),
  ).toEqual(items);
  return items;
}

describe.each([
  ["Claude", FORMATS.CLAUDE, readClaude],
  ["Responses", FORMATS.OPENAI_RESPONSES, readResponses],
])("a %s client that streams", (_, clientFormat, read) => {
  it("reads a line for each Gemini image, with everything around it complete and in order", () => {
    const events = stream(
      clientFormat,
      FORMATS.GEMINI,
      geminiEvents([
        thought("Sketch first."),
        { text: "Here it is." },
        IMAGE,
        thought("Now a second."),
        SIGNED_IMAGE,
        CALL,
        IMAGE,
        { text: "Done." },
      ]),
    );

    expect(read(events)).toEqual([
      ["thinking", "Sketch first."],
      ["text", `Here it is.${NOTE}`],
      ["thinking", "Now a second."],
      ["text", NOTE],
      ["tool_use", JSON.stringify(CALL.functionCall.args)],
      ["text", `${NOTE}Done.`],
    ]);
    expect(JSON.stringify(events)).not.toContain(IMAGE_DATA);
  });

  it("gets a finished message when the reply is only an image", () => {
    const events = stream(clientFormat, FORMATS.GEMINI, geminiEvents([IMAGE]));

    expect(read(events)).toEqual([["text", NOTE]]);
  });

  it("reads one line per image when a chat provider sends them beside text and the finish", () => {
    const image = { type: "image_url", image_url: { url: `data:image/png;base64,${IMAGE_DATA}` } };
    const events = stream(clientFormat, FORMATS.OPENAI, [
      {
        choices: [{ delta: { content: "Two:", images: [image, image] }, finish_reason: "stop" }],
        usage: CHAT_USAGE,
      },
    ]);

    expect(read(events)).toEqual([["text", `Two:${NOTE}${NOTE}`]]);
  });
});

it("a Responses client reads the line as text while a <think> block is open", () => {
  const events = stream(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, [
    { choices: [{ delta: { content: "<think>Plan" } }] },
    { choices: [{ delta: { images: [{}] } }] },
    { choices: [{ delta: { content: " on</think>Done." } }] },
    { choices: [{ delta: {}, finish_reason: "stop" }], usage: CHAT_USAGE },
  ]);

  expect(readResponses(events)).toEqual([
    ["thinking", "Plan"],
    ["text", NOTE],
    ["thinking", " on"],
    ["text", "Done."],
  ]);
});

it("a Responses client gets a finished reply when the finish comes inside a <think> block", () => {
  const events = stream(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, [
    { choices: [{ delta: { content: "<think>abc" }, finish_reason: "stop" }], usage: CHAT_USAGE },
  ]);

  expect(readResponses(events)).toEqual([["thinking", "abc"]]);
});

it("a Responses client gets a tool call's full arguments when an image arrives between them", () => {
  const callDelta = (toolCall) => ({
    choices: [{ delta: { tool_calls: [{ index: 0, ...toolCall }] } }],
  });
  const events = stream(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, [
    callDelta({ id: "call-1", function: { name: "search", arguments: '{"query":' } }),
    { choices: [{ delta: { images: [{}] } }] },
    callDelta({ function: { arguments: '"gates"}' } }),
    { choices: [{ delta: {}, finish_reason: "tool_calls" }], usage: CHAT_USAGE },
  ]);

  expect(readResponses(events)).toEqual([
    ["tool_use", '{"query":"gates"}'],
    ["text", NOTE],
  ]);
});
