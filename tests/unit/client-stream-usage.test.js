import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { createPassthroughStreamWithLogger, createSSETransformStreamWithLogger } from "../../open-sse/utils/stream.js";
import { jsonResponseToSSE } from "../../open-sse/handlers/chatCore/jsonToSSE.js";

const USAGE = { prompt_tokens: 1234, completion_tokens: 567, total_tokens: 1801 };
const base = { id: "chatcmpl-1", object: "chat.completion.chunk", created: 1700000000, model: "m" };
const line = (obj) => `data: ${JSON.stringify(obj)}\n\n`;
const contentChunk = line({
  ...base,
  choices: [{ index: 0, delta: { role: "assistant", content: "Hello" }, finish_reason: null }],
});
const finishChunk = line({ ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] });
const trailer = line({ ...base, choices: [], usage: USAGE });
const body = { model: "m", messages: [{ role: "user", content: "hi" }] };

function drive(transform) {
  const encoder = new TextEncoder();
  const decoder = new TextDecoder();
  let up;
  const upstream = new ReadableStream({ start: (c) => (up = c) });
  const reader = upstream.pipeThrough(transform).getReader();
  let text = "";
  const finished = (async () => {
    for (;;) {
      const { value, done } = await reader.read();
      if (value) text += decoder.decode(value, { stream: true });
      if (done) return text;
    }
  })();
  const flush = async () => {
    await new Promise((r) => setImmediate(r));
    return text;
  };
  return {
    send: (s) => up.enqueue(encoder.encode(s)),
    end: () => up.close(),
    flush,
    readAll: () => finished,
    get text() {
      return text;
    },
  };
}

const claudeEvents = (text) =>
  text
    .split("\n\n")
    .map((b) => ({ event: b.match(/^event: (.+)$/m)?.[1], data: b.match(/^data: (.+)$/m)?.[1] }))
    .filter((e) => e.event)
    .map((e) => ({ event: e.event, data: JSON.parse(e.data) }));

const dataChunks = (text) =>
  text
    .split("\n")
    .filter((l) => l.startsWith("data: {"))
    .map((l) => JSON.parse(l.slice(6)));

afterEach(() => vi.useRealTimers());

describe("Claude client behind an OpenAI chat stream", () => {
  const claude = () =>
    createSSETransformStreamWithLogger(FORMATS.OPENAI, FORMATS.CLAUDE, "test", null, null, "m", null, body);

  it("streams content immediately, holds message_delta for the trailer, and emits real usage", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const s = drive(claude());
    s.send(contentChunk);
    expect(await s.flush()).toContain("text_delta");

    s.send(finishChunk);
    await vi.advanceTimersByTimeAsync(10);
    expect(s.text).not.toContain("message_delta");

    s.send(trailer + "data: [DONE]\n\n");
    s.end();
    const events = claudeEvents(await s.readAll());
    const delta = events.find((e) => e.event === "message_delta");
    expect(delta.data.usage).toEqual({ input_tokens: USAGE.prompt_tokens, output_tokens: USAGE.completion_tokens });
    expect(events.at(-1).event).toBe("message_stop");
    expect(events.filter((e) => e.event === "message_stop")).toHaveLength(1);
  });

  it("releases message_delta at [DONE] with an estimate when the upstream sends no usage", async () => {
    const s = drive(claude());
    s.send(contentChunk + finishChunk + "data: [DONE]\n\n");
    s.end();
    const events = claudeEvents(await s.readAll());
    const delta = events.find((e) => e.event === "message_delta");
    expect(delta.data.usage.estimated).toBe(true);
  });

  it("releases message_delta after the flush timeout on a stalled upstream", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const s = drive(claude());
    s.send(contentChunk + finishChunk);
    await vi.advanceTimersByTimeAsync(10);
    expect(s.text).not.toContain("message_delta");
    await vi.advanceTimersByTimeAsync(3000);
    expect(s.text).toContain("message_delta");
    expect(s.text.trimEnd().endsWith('data: {"type":"message_stop"}')).toBe(true);
    s.end();
    await s.readAll();
  });
});

describe("the reasoning tokens of a reply streamed to a Claude client", () => {
  const chatReply =
    contentChunk +
    finishChunk +
    line({
      ...base,
      choices: [],
      usage: { prompt_tokens: 100, completion_tokens: 12, total_tokens: 112, completion_tokens_details: { reasoning_tokens: 8 } },
    }) +
    "data: [DONE]\n\n";
  const geminiReply = line({
    candidates: [{ index: 0, content: { role: "model", parts: [{ text: "Hello" }] }, finishReason: "STOP" }],
    usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 4, thoughtsTokenCount: 8, totalTokenCount: 112 },
  });

  it.each([
    ["a chat provider", FORMATS.OPENAI, chatReply],
    ["a Gemini provider", FORMATS.GEMINI, geminiReply],
  ])("are recorded for %s and not sent to the client", async (_, providerFormat, reply) => {
    const recorded = [];
    const s = drive(
      createSSETransformStreamWithLogger(providerFormat, FORMATS.CLAUDE, "test", null, null, "m", null, body, (_reply, usage) =>
        recorded.push(usage),
      ),
    );
    s.send(reply);
    s.end();
    const delta = claudeEvents(await s.readAll()).find((e) => e.event === "message_delta");

    expect(recorded).toEqual([{ input_tokens: 100, output_tokens: 12, reasoning_tokens: 8 }]);
    expect(delta.data.usage).toEqual({ input_tokens: 100, output_tokens: 12 });
  });
});

describe("OpenAI client, passthrough stream", () => {
  it("folds an unrequested usage trailer into the finish chunk and drops the trailer", async () => {
    const s = drive(
      createPassthroughStreamWithLogger("test", null, "m", null, body, null, null, {
        awaitTrailer: true,
        dropTrailer: true,
      }),
    );
    s.send(contentChunk);
    expect(await s.flush()).toContain("Hello");
    s.send(finishChunk + trailer + "data: [DONE]\n\n");
    s.end();
    const chunks = dataChunks(await s.readAll());
    expect(chunks.filter((c) => c.usage && !c.choices.length)).toHaveLength(0);
    const finish = chunks.find((c) => c.choices[0]?.finish_reason);
    expect(finish.usage).toMatchObject({
      prompt_tokens: USAGE.prompt_tokens,
      completion_tokens: USAGE.completion_tokens,
    });
  });
});

describe("a chat provider that sends no token counts", () => {
  const REFUSAL_PIECES = ["I can't ", "help with that."];
  const REFUSAL_TOKENS = 5;
  const HELLO_TOKENS = 1;
  const deltaChunk = (delta) => line({ ...base, choices: [{ index: 0, delta, finish_reason: null }] });
  const refusalChunk = (refusal) => deltaChunk({ refusal });
  const forwardedRefusalChunk = (refusal) => deltaChunk({ role: "assistant", refusal });
  const ending = finishChunk + "data: [DONE]\n\n";

  const chatStream = (onStreamComplete, clientBody = body) =>
    createPassthroughStreamWithLogger("test", null, "m", null, clientBody, onStreamComplete);
  const translatedStream = (clientFormat) => (onStreamComplete) =>
    createSSETransformStreamWithLogger(FORMATS.OPENAI, clientFormat, "test", null, null, "m", null, body, onStreamComplete);

  const clients = [
    { client: "chat", stream: chatStream },
    { client: "Claude", stream: translatedStream(FORMATS.CLAUDE) },
    { client: "Responses", stream: translatedStream(FORMATS.OPENAI_RESPONSES) },
  ];

  async function recordedOutputTokens(stream, upstream) {
    const recorded = [];
    const s = drive(stream((_reply, usage) => recorded.push(usage)));
    s.send(upstream);
    s.end();
    await s.readAll();
    expect(recorded).toHaveLength(1);
    return recorded[0]?.completion_tokens ?? recorded[0]?.output_tokens;
  }

  it.each(clients)("records an estimate that covers a refusal to a $client client", async ({ stream }) => {
    const upstream = REFUSAL_PIECES.map(refusalChunk).join("") + ending;
    expect(await recordedOutputTokens(stream, upstream)).toBe(REFUSAL_TOKENS);
  });

  it.each(clients)("adds nothing for an unusable refusal to a $client client", async ({ stream }) => {
    const unusable = ["", null, 42, ["a", "b", "c", "d"], { length: 4000 }].map(forwardedRefusalChunk).join("");
    expect(await recordedOutputTokens(stream, contentChunk + unusable + ending)).toBe(HELLO_TOKENS);
  });

  it("sends the requested usage chunk for a reply that holds only a refusal", async () => {
    const s = drive(chatStream(null, { ...body, stream: true, stream_options: { include_usage: true } }));
    s.send(REFUSAL_PIECES.map(refusalChunk).join("") + ending);
    s.end();
    const usageChunks = dataChunks(await s.readAll()).filter((c) => c.usage);
    expect(usageChunks).toHaveLength(1);
    expect(usageChunks[0]).toMatchObject({ choices: [], usage: { completion_tokens: REFUSAL_TOKENS } });
  });
});

describe("OpenAI client behind a Responses-API stream", () => {
  const responses = (events) =>
    events.map(([type, data]) => `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`).join("");
  const done = {
    id: "resp_1",
    object: "response",
    model: "m",
    status: "completed",
    output: [],
    usage: { input_tokens: 1234, output_tokens: 567, total_tokens: 1801 },
  };
  const upstream = responses([
    ["response.created", { response: { ...done, status: "in_progress", usage: null } }],
    ["response.output_text.delta", { output_index: 0, content_index: 0, item_id: "msg_1", delta: "Hello" }],
    ["response.completed", { response: done }],
  ]);

  it.each([false, true])("places usage on the right frame and ends with [DONE] (includeUsage=%s)", async (includeUsage) => {
    const clientBody = { ...body, stream: true, ...(includeUsage && { stream_options: { include_usage: true } }) };
    const s = drive(
      createSSETransformStreamWithLogger(FORMATS.OPENAI_RESPONSES, FORMATS.OPENAI, "test", null, null, "m", null, clientBody),
    );
    s.send(upstream);
    s.end();
    const text = await s.readAll();
    expect(text.split("data: [DONE]").length - 1).toBe(1);
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
    const chunks = dataChunks(text);
    const finish = chunks.find((c) => c.choices?.[0]?.finish_reason);
    const trailers = chunks.filter((c) => c.usage && !c.choices?.length);
    expect(chunks.filter((c) => c.usage)).toHaveLength(1);
    expect(trailers).toHaveLength(includeUsage ? 1 : 0);
    if (includeUsage) {
      expect(finish.usage).toBeUndefined();
      expect(trailers[0].usage).toMatchObject({ prompt_tokens: 1234, completion_tokens: 567 });
    } else {
      expect(finish.usage).toMatchObject({ prompt_tokens: 1234, completion_tokens: 567 });
    }
  });
});

describe("JSON answer replayed as an OpenAI stream", () => {
  const json = {
    id: "c1",
    object: "chat.completion",
    created: 1,
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", content: "Hi" }, finish_reason: "stop" }],
    usage: { prompt_tokens: 3234, completion_tokens: 567, total_tokens: 3801 },
  };

  it("attaches usage to the finish chunk when includeUsage is omitted", () => {
    const chunks = dataChunks(jsonResponseToSSE(json, FORMATS.OPENAI));
    expect(chunks.filter((c) => !c.choices.length)).toHaveLength(0);
    expect(chunks.filter((c) => c.usage)).toHaveLength(1);
    expect(chunks.find((c) => c.choices[0]?.finish_reason).usage).toEqual(json.usage);
  });

  it("emits a usage-only trailer with realUsage when includeUsage is true", () => {
    const text = jsonResponseToSSE(json, FORMATS.OPENAI, { includeUsage: true, realUsage: USAGE });
    const chunks = dataChunks(text);
    expect(chunks.filter((c) => c.usage)).toHaveLength(1);
    expect(chunks.find((c) => c.choices[0]?.finish_reason).usage).toBeUndefined();
    expect(chunks.filter((c) => !c.choices.length)).toEqual([expect.objectContaining({ usage: USAGE })]);
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
  });
});

describe("OpenAI passthrough: held finish chunks", () => {
  const pass = (onStreamComplete = null) =>
    createPassthroughStreamWithLogger("test", null, "m", null, body, onStreamComplete, null, {
      awaitTrailer: true,
      dropTrailer: true,
    });
  const choice = (index, delta, finish_reason = null) => line({ ...base, choices: [{ index, delta, finish_reason }] });

  it("keeps every choice's finish chunk when n>1", async () => {
    const s = drive(pass());
    s.send(
      choice(0, { content: "a" }) +
        choice(1, { content: "b" }) +
        choice(0, {}, "stop") +
        choice(1, {}, "length") +
        "data: [DONE]\n\n",
    );
    s.end();
    const finishes = dataChunks(await s.readAll()).filter((c) => c.choices[0]?.finish_reason);
    expect(finishes.map((c) => [c.choices[0].index, c.choices[0].finish_reason])).toEqual([
      [0, "stop"],
      [1, "length"],
    ]);
  });

  it("sends content riding on the finish chunk immediately and holds only the empty finish", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const s = drive(pass());
    s.send(choice(0, { content: "Hello" }, "stop"));
    await vi.advanceTimersByTimeAsync(10);
    const early = dataChunks(s.text);
    expect(early).toHaveLength(1);
    expect(early[0].choices[0]).toMatchObject({ delta: { content: "Hello" }, finish_reason: null });
    await vi.advanceTimersByTimeAsync(3000);
    const finish = dataChunks(s.text).find((c) => c.choices[0]?.finish_reason);
    expect(finish.choices[0]).toMatchObject({ delta: {}, finish_reason: "stop" });
    s.end();
    await s.readAll();
  });

  it("invokes onStreamComplete once when the client cancels while a finish is held", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const completed = [];
    const transform = pass((usage) => completed.push(usage));
    const writer = transform.writable.getWriter();
    const reader = transform.readable.getReader();
    writer.write(new TextEncoder().encode(contentChunk + finishChunk)).catch(() => {});
    await reader.read();
    await reader.cancel("client gone");
    await vi.advanceTimersByTimeAsync(5000);
    expect(completed).toHaveLength(1);
  });
});
