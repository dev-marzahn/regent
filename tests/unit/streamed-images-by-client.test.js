import { createRequire } from "node:module";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { transformOpenAISSEToGeminiSSE } from "../../open-sse/translator/concerns/geminiReply.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { initState, translateResponse } from "../../open-sse/translator/index.js";
import { parseEventFrame } from "../../open-sse/utils/awsEventStream.js";
import { transformToOllama } from "../../open-sse/utils/ollamaTransform.js";

const { intercept } = createRequire(import.meta.url)("../../src/mitm/handlers/kiro.js");

const NOTE = "\n[Image left out: it can't be passed on in this streamed reply.]\n";
const FIRST = "Zmlyc3QtaW1hZ2U=";
const SECOND = "c2Vjb25kLWltYWdlIQ==";
const imageAt = (url) => ({ type: "image_url", image_url: { url } });
const PNG = imageAt(`data:image/png;base64,${FIRST}`);
const JPEG = imageAt(`data:image/jpeg;base64,${SECOND}`);
const LINK = imageAt("https://images.example/gate.png");

const chunk = (delta, finish_reason = null) => ({ choices: [{ delta, finish_reason }] });
const callDelta = (fragment, id) => [{ index: 0, ...(id && { id }), function: fragment }];

const providerReply = (chunks) =>
  new Response(
    [...chunks.map((event) => JSON.stringify(event)), "[DONE]"]
      .map((data) => `data: ${data}\n\n`)
      .join(""),
    { headers: { "Content-Type": "text/event-stream" } },
  );

function readPart({ text, thought, inlineData, functionCall }) {
  if (inlineData) return ["image", inlineData];
  if (functionCall) return ["call", functionCall.args];
  return [thought ? "thinking" : "text", text];
}

const readCandidates = (events) =>
  events.flatMap(({ candidates }) => candidates[0].content.parts.map(readPart));

async function geminiClient(chunks) {
  const reply = await transformOpenAISSEToGeminiSSE(providerReply(chunks), "demo").text();
  const events = reply.split("\r\n\r\n").filter(Boolean);
  return readCandidates(events.map((event) => JSON.parse(event.slice("data: ".length))));
}

async function antigravityClient(chunks) {
  const state = initState(FORMATS.ANTIGRAVITY);
  const events = chunks.flatMap((event) =>
    translateResponse(FORMATS.OPENAI, FORMATS.ANTIGRAVITY, event, state),
  );
  return readCandidates(events.map(({ response }) => response));
}

async function ollamaClient(chunks) {
  const reply = await (await transformToOllama(providerReply(chunks), "demo")).text();
  const lines = reply
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(lines.filter(({ done }) => done)).toEqual([lines.at(-1)]);
  return lines.flatMap(({ message: { thinking, content, images = [], tool_calls = [] } }) => [
    ...(thinking ? [["thinking", thinking]] : []),
    ...(content ? [["text", content]] : []),
    ...images.map((data) => ["image", data]),
    ...tool_calls.map((call) => ["call", call.function.arguments]),
  ]);
}

function readFrames(bytes) {
  const frames = [];
  for (let start = 0; start < bytes.length; start += bytes.readUInt32BE(start)) {
    const frame = parseEventFrame(bytes.subarray(start, start + bytes.readUInt32BE(start)));
    frames.push([frame.headers[":event-type"], frame.payload]);
  }
  return frames;
}

const KIRO_EVENT = {
  reasoningContentEvent: ({ content }) => ["thinking", content],
  assistantResponseEvent: ({ content }) => ["text", content],
  toolUseEvent: ({ input }) => ["call", input],
};

async function kiroClient(chunks) {
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => providerReply(chunks)),
  );
  const written = [];
  const response = {
    writeHead: vi.fn(),
    write: (bytes) => written.push(bytes),
    end: vi.fn(),
  };
  const request = {
    conversationState: { currentMessage: { userInputMessage: { content: "Draw a gate" } } },
  };
  await intercept({ headers: {} }, response, Buffer.from(JSON.stringify(request)), "demo");
  expect(fetch).toHaveBeenCalledTimes(1);
  return readFrames(Buffer.concat(written))
    .filter(([type, payload]) => type in KIRO_EVENT && !(type === "toolUseEvent" && !payload.input))
    .map(([type, payload]) => KIRO_EVENT[type](payload));
}

const inlineData = (mimeType, data) => ({ mimeType, data });
const FIRST_PART = ["image", inlineData("image/png", FIRST)];
const SECOND_PART = ["image", inlineData("image/jpeg", SECOND)];

afterEach(() => vi.unstubAllGlobals());

const everythingAroundImages = [
  chunk({ reasoning_content: "Sketch.", images: [PNG] }),
  chunk({ content: "Two:", images: [PNG, JPEG] }),
  chunk({
    images: [JPEG],
    tool_calls: callDelta({ name: "search", arguments: '{"query":' }, "call-1"),
  }),
  chunk({ tool_calls: callDelta({ arguments: '"gates"}' }) }),
  chunk({ content: "Done.", images: [PNG] }, "tool_calls"),
];
const CALL = ["call", { query: "gates" }];

describe("images in a streamed reply", () => {
  it.each([
    ["Gemini", geminiClient],
    ["Antigravity", antigravityClient],
  ])("reach a %s client as inlineData, with everything around them complete", async (_, client) => {
    expect(await client(everythingAroundImages)).toEqual([
      ["thinking", "Sketch."],
      FIRST_PART,
      ["text", "Two:"],
      FIRST_PART,
      SECOND_PART,
      SECOND_PART,
      ["text", "Done."],
      FIRST_PART,
      CALL,
    ]);
  });

  it("reach an Ollama client as raw base64, with everything around them complete", async () => {
    expect(await ollamaClient(everythingAroundImages)).toEqual([
      ["thinking", "Sketch."],
      ["image", FIRST],
      ["text", "Two:"],
      ["image", FIRST],
      ["image", SECOND],
      ["image", SECOND],
      ["text", "Done."],
      ["image", FIRST],
      CALL,
    ]);
  });

  it("become a line each for a Kiro client, with everything around them complete", async () => {
    expect(await kiroClient(everythingAroundImages)).toEqual([
      ["thinking", "Sketch."],
      ["text", NOTE],
      ["text", "Two:"],
      ["text", NOTE + NOTE],
      ["call", '{"query":'],
      ["text", NOTE],
      ["call", '"gates"}'],
      ["text", "Done."],
      ["text", NOTE],
    ]);
  });

  it.each([
    ["Gemini", geminiClient, [["text", NOTE], FIRST_PART]],
    ["Antigravity", antigravityClient, [["text", NOTE], FIRST_PART]],
    [
      "Ollama",
      ollamaClient,
      [
        ["text", NOTE],
        ["image", FIRST],
      ],
    ],
    ["Kiro", kiroClient, [["text", NOTE + NOTE]]],
  ])("%s: a link becomes the line and is never fetched", async (_, client, expected) => {
    const fetched = vi.fn();
    vi.stubGlobal("fetch", fetched);

    expect(await client([chunk({ images: [LINK, PNG] }, "stop")])).toEqual(expected);
    expect(fetched).not.toHaveBeenCalled();
  });

  it.each([
    ["Gemini", geminiClient],
    ["Antigravity", antigravityClient],
    ["Ollama", ollamaClient],
    ["Kiro", kiroClient],
  ])("%s: malformed images become the line and the reply goes on", async (_, client) => {
    const malformed = [
      null,
      {},
      imageAt(42),
      imageAt("data:image/png;base64,not base64!"),
      imageAt("data:image/png;base64,Zmlyc"),
      imageAt("data:text/html;base64,PGI+"),
    ];
    const reply = await client([
      chunk({ images: "not a list" }),
      chunk({ images: malformed }),
      chunk({ content: "Done." }, "stop"),
    ]);

    expect(reply.map(([, text]) => text).join("")).toBe(`${NOTE.repeat(malformed.length)}Done.`);
  });

  it.each([
    ["line breaks in the data", `data:image/png;base64,${FIRST.slice(0, 8)}\r\n${FIRST.slice(8)}`],
    ["no padding", `data:image/png;base64,${FIRST.replace("=", "")}`],
    ["a MIME parameter", `data:image/png;charset=utf-8;base64,${FIRST}`],
    ["an uppercase MIME type", `data:IMAGE/PNG;base64,${FIRST}`],
  ])("arrive in standard form when the provider sends %s", async (_, url) => {
    expect(await geminiClient([chunk({ images: [imageAt(url)] }, "stop")])).toEqual([FIRST_PART]);
  });
});
