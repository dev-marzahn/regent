import { afterEach, describe, it, expect, vi } from "vite-plus/test";
import * as fc from "fast-check";
import {
  deltaHasClientContent,
  deltaHasReasoning,
  inspectSSELine,
  scanSSEBuffer,
  isNoRetryFinish,
  peekStreamForContent,
  reconstructStream,
} from "../../open-sse/services/emptyFailover.js";
import { settleUnderFakeClock } from "./helpers/fakeClock.js";

vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);

const enc = new TextEncoder();
const dec = new TextDecoder();

function sseStream(frames, delays = []) {
  let i = 0;
  return new ReadableStream({
    async pull(controller) {
      if (i >= frames.length) {
        controller.close();
        return;
      }
      const d = delays[i] || 0;
      if (d) await new Promise((r) => setTimeout(r, d));
      controller.enqueue(enc.encode(frames[i]));
      i++;
    },
  });
}

async function drain(stream) {
  const rd = stream.getReader();
  let out = "";
  while (true) {
    const { done, value } = await rd.read();
    if (done) break;
    out += dec.decode(value);
  }
  return out;
}

const ROLE = `data: {"id":"x","choices":[{"index":0,"delta":{"role":"assistant"},"finish_reason":null}]}\n\n`;
const EMPTY_STOP = `data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":30194,"completion_tokens":15}}\n\n`;
const CONTENT = `data: {"id":"x","choices":[{"index":0,"delta":{"content":"OK"},"finish_reason":null}]}\n\n`;
const DONE = `data: [DONE]\n\n`;
const FILTER_STOP = `data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"content_filter"}]}\n\n`;
const REASONING = `data: {"id":"x","choices":[{"index":0,"delta":{"reasoning_content":"thinking..."},"finish_reason":null}]}\n\n`;
const KEEPALIVE = `data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":null}]}\n\n`;

afterEach(() => {
  vi.useRealTimers();
});

describe("peek bounds and client abort", () => {
  function endlessStream(frame, { onCancel } = {}) {
    const bytes = enc.encode(frame);
    return new ReadableStream({
      pull(controller) {
        controller.enqueue(bytes);
      },
      cancel() {
        onCancel?.();
      },
    });
  }

  it("commits an always-ready content-less stream at the byte cap", async () => {
    const p = await peekStreamForContent(endlessStream(KEEPALIVE), {
      deadlineMs: 60_000,
      maxBytes: 64 * 1024,
    });
    expect(p.outcome).toBe("content");
    expect(p.capped).toBe(true);
    const buffered = p.head.reduce((n, c) => n + c.byteLength, 0);
    expect(buffered).toBeGreaterThanOrEqual(64 * 1024);
    expect(buffered).toBeLessThan(64 * 1024 + 1024);
    p.reader.cancel().catch(() => {});
  });

  it("cannot let an always-ready stream starve the deadline", async () => {
    vi.useFakeTimers();
    let reads = 0;
    const bytes = enc.encode(KEEPALIVE);
    const stream = new ReadableStream({
      pull(controller) {
        reads++;
        if (reads === 5) vi.advanceTimersByTime(150);
        controller.enqueue(bytes);
      },
    });
    const p = await peekStreamForContent(stream, { deadlineMs: 100, maxBytes: 1024 ** 3 });
    expect(p.outcome).toBe("content");
    expect(p.timedOut).toBe(true);
    p.reader.cancel().catch(() => {});
  });

  it("bounds a long unterminated line by the byte cap", async () => {
    const p = await peekStreamForContent(endlessStream("x".repeat(4096)), {
      deadlineMs: 60_000,
      maxBytes: 256 * 1024,
    });
    expect(p.outcome).toBe("content");
    expect(p.capped).toBe(true);
    p.reader.cancel().catch(() => {});
  });

  it.each([
    ["maxBytes=0", [ROLE, CONTENT, DONE], { maxBytes: 0 }, "content", false],
    ["deadlineMs=0", [ROLE, EMPTY_STOP, DONE], { deadlineMs: 0 }, "empty", false],
    ["deadlineMs=NaN", [ROLE, CONTENT, DONE], { deadlineMs: NaN }, "content", false],
  ])("clamps invalid bound %s to default", async (_label, frames, opts, outcome, capped) => {
    const p = await peekStreamForContent(sseStream(frames), opts);
    expect(p.outcome).toBe(outcome);
    expect(p.capped).toBe(capped);
  });

  it("ends as aborted and cancels upstream when client aborts during peek", async () => {
    const ctrl = new AbortController();
    let cancelled = false;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(enc.encode(ROLE));
      },
      cancel() {
        cancelled = true;
      },
    });
    const p = await settleUnderFakeClock(async () => {
      setTimeout(() => ctrl.abort(), 20);
      return peekStreamForContent(body, { deadlineMs: 10_000, signal: ctrl.signal });
    });
    expect(p.outcome).toBe("aborted");
    await Promise.resolve();
    expect(cancelled).toBe(true);
  });

  it("ends before reading when signal is already aborted", async () => {
    const ctrl = new AbortController();
    ctrl.abort();
    const p = await peekStreamForContent(sseStream([ROLE, CONTENT, DONE]), { signal: ctrl.signal });
    expect(p.outcome).toBe("aborted");
  });
});

describe("deltaHasClientContent", () => {
  it("accepts non-empty content, content arrays, tool_calls, and output_text; rejects empty or metadata-only deltas", async () => {
    const nonEmptyStr = fc.string({ minLength: 1 });
    await fc.assert(
      fc.property(
        fc.oneof(
          nonEmptyStr.map((s) => ({ delta: { content: s }, expected: true })),
          nonEmptyStr.map((s) => ({
            delta: { content: [{ type: "text", text: s }] },
            expected: true,
          })),
          nonEmptyStr.map((id) => ({ delta: { tool_calls: [{ id }] }, expected: true })),
          nonEmptyStr.map((s) => ({ delta: { output_text: s }, expected: true })),
          fc.constant({ delta: { role: "assistant" }, expected: false }),
          fc.constant({ delta: { content: "" }, expected: false }),
          fc.constant({ delta: { content: [] }, expected: false }),
          nonEmptyStr.map((s) => ({ delta: { reasoning_content: s }, expected: false })),
          fc.constantFrom(null, undefined, "x", 42).map((d) => ({ delta: d, expected: false })),
        ),
        ({ delta, expected }) => {
          expect(deltaHasClientContent(delta)).toBe(expected);
        },
      ),
    );
  });

  it("detects reasoning text and reasoning_details in deltaHasReasoning", () => {
    expect(deltaHasReasoning({ reasoning: "step" })).toBe(true);
    expect(deltaHasReasoning({ reasoning_details: [{ type: "text", text: "step" }] })).toBe(true);
    expect(deltaHasReasoning(null)).toBe(false);
  });
});

const ev = (o) => `data: ${JSON.stringify(o)}`;

describe("inspectSSELine", () => {
  const fcItem = {
    id: "fc_call_1",
    type: "function_call",
    arguments: "",
    call_id: "call_1",
    name: "f",
  };
  const ctcItem = {
    id: "ctc_call_2",
    type: "custom_tool_call",
    input: "",
    call_id: "call_2",
    name: "apply_patch",
  };

  it.each([
    ["[DONE]", "data: [DONE]", { content: false, finishReason: null }],
    ["OpenAI role frame", ROLE.trim(), { content: false, finishReason: null }],
    ["OpenAI empty stop", EMPTY_STOP.trim(), { content: false, finishReason: "stop" }],
    ["OpenAI content frame", CONTENT.trim(), { content: true, finishReason: null }],
    ["non-data event line", "event: ping", { content: false, finishReason: null }],
    ["SSE comment line", ": keep-alive", { content: false, finishReason: null }],
    [
      "Claude text_delta",
      ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "hi" } }),
      { content: true },
    ],
    [
      "Claude empty text_delta",
      ev({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "" } }),
      { content: false },
    ],
    [
      "Claude thinking_delta",
      ev({
        type: "content_block_delta",
        index: 0,
        delta: { type: "thinking_delta", thinking: "hmm" },
      }),
      { content: false, alive: true },
    ],
    [
      "Claude thinking start",
      ev({
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "" },
      }),
      { content: false, alive: true },
    ],
    [
      "Claude tool_use start",
      ev({
        type: "content_block_start",
        index: 1,
        content_block: { type: "tool_use", id: "t", name: "f", input: {} },
      }),
      { content: true },
    ],
    [
      "Claude input_json_delta",
      ev({
        type: "content_block_delta",
        index: 1,
        delta: { type: "input_json_delta", partial_json: '{"a":' },
      }),
      { content: true },
    ],
    [
      "Claude message_start",
      ev({ type: "message_start", message: { content: [] } }),
      { content: false },
    ],
    [
      "Claude empty text start",
      ev({ type: "content_block_start", index: 0, content_block: { type: "text", text: "" } }),
      { content: false },
    ],
    ["Claude ping", ev({ type: "ping" }), { content: false }],
    ["Claude message_stop", ev({ type: "message_stop" }), { content: false }],
    [
      "Claude error",
      ev({ type: "error", error: { type: "api_error", message: "x" } }),
      { content: false },
    ],
    [
      "Claude end_turn",
      ev({ type: "message_delta", delta: { stop_reason: "end_turn" } }),
      { finishReason: "stop" },
    ],
    [
      "Claude refusal",
      ev({ type: "message_delta", delta: { stop_reason: "refusal" } }),
      { finishReason: "content_filter" },
    ],
    [
      "Responses text delta",
      ev({ type: "response.output_text.delta", item_id: "msg_1", delta: "hi" }),
      { content: true },
    ],
    [
      "Responses empty text delta",
      ev({ type: "response.output_text.delta", item_id: "msg_1", delta: "" }),
      { content: false },
    ],
    [
      "Responses text done",
      ev({ type: "response.output_text.done", item_id: "msg_1", text: "hi" }),
      { content: true },
    ],
    [
      "Responses empty text done",
      ev({ type: "response.output_text.done", item_id: "msg_1", text: "" }),
      { content: false },
    ],
    [
      "Responses function_call added",
      ev({ type: "response.output_item.added", output_index: 0, item: fcItem }),
      { content: true },
    ],
    [
      "Responses function_call done",
      ev({
        type: "response.output_item.done",
        output_index: 0,
        item: { ...fcItem, arguments: "{}" },
      }),
      { content: true },
    ],
    [
      "Responses custom_tool_call added",
      ev({ type: "response.output_item.added", output_index: 0, item: ctcItem }),
      { content: true },
    ],
    [
      "Responses args delta",
      ev({ type: "response.function_call_arguments.delta", item_id: "fc_call_1", delta: '{"a":' }),
      { content: true },
    ],
    [
      "Responses empty args delta",
      ev({ type: "response.function_call_arguments.delta", item_id: "fc_call_1", delta: "" }),
      { content: false },
    ],
    [
      "Responses custom_tool delta",
      ev({ type: "response.custom_tool_call_input.delta", item_id: "ctc_call_2", delta: "***" }),
      { content: true },
    ],
    [
      "Responses reasoning summary delta",
      ev({
        type: "response.reasoning_summary_text.delta",
        item_id: "rs_1",
        summary_index: 0,
        delta: "t",
      }),
      { content: false, alive: true },
    ],
    [
      "Responses reasoning text delta",
      ev({ type: "response.reasoning_text.delta", item_id: "rs_1", delta: "t" }),
      { content: false, alive: true },
    ],
    [
      "Responses empty reasoning delta",
      ev({ type: "response.reasoning_text.delta", item_id: "rs_1", delta: "" }),
      { content: false, alive: false },
    ],
    [
      "Responses reasoning item added",
      ev({
        type: "response.output_item.added",
        output_index: 0,
        item: { id: "rs_1", type: "reasoning", summary: [] },
      }),
      { content: false },
    ],
    [
      "Responses created",
      ev({
        type: "response.created",
        response: { id: "resp_1", status: "in_progress", output: [] },
      }),
      { content: false },
    ],
    [
      "Responses completed",
      ev({ type: "response.completed", response: { id: "resp_1", status: "completed" } }),
      { content: false, finishReason: "stop" },
    ],
    [
      "Responses incomplete filter",
      ev({
        type: "response.incomplete",
        response: { status: "incomplete", incomplete_details: { reason: "content_filter" } },
      }),
      { content: false, finishReason: "content_filter" },
    ],
    [
      "Responses incomplete length",
      ev({
        type: "response.incomplete",
        response: { status: "incomplete", incomplete_details: { reason: "max_output_tokens" } },
      }),
      { finishReason: "length" },
    ],
    [
      "Responses failed",
      ev({
        type: "response.failed",
        response: { status: "failed", error: { code: "server_error", message: "x" } },
      }),
      { content: false, finishReason: "failed" },
    ],
  ])("classifies %s", (_label, line, expected) => {
    expect(inspectSSELine(line)).toMatchObject(expected);
  });
});

describe("scanSSEBuffer and isNoRetryFinish", () => {
  it("latches content across chunks and buffers incomplete trailing lines", () => {
    const warn = vi.spyOn(console, "log").mockImplementation(() => {});
    const empty = scanSSEBuffer(ROLE + EMPTY_STOP);
    expect(empty.sawContent).toBe(false);
    expect(empty.finishReason).toBe("stop");

    const half = CONTENT.slice(0, 30);
    const partial = scanSSEBuffer(ROLE + half);
    expect(partial.sawContent).toBe(false);
    expect(partial.pending).toBe(half);
    expect(warn).not.toHaveBeenCalled();

    scanSSEBuffer(partial.pending + CONTENT.slice(30), partial);
    expect(partial.sawContent).toBe(true);
    warn.mockRestore();
  });

  it.each([
    ["content_filter", true],
    ["stop", false],
    ["failed", false],
    [null, false],
  ])("isNoRetryFinish(%s) is %s", (reason, expected) => {
    expect(isNoRetryFinish(reason)).toBe(expected);
  });
});

describe("peekStreamForContent and reconstructStream", () => {
  it("reports empty with finishReason stop and replays both empty and content streams byte-faithfully", async () => {
    const emptyFrames = [ROLE, EMPTY_STOP, DONE];
    const pEmpty = await peekStreamForContent(sseStream(emptyFrames));
    expect(pEmpty.outcome).toBe("empty");
    expect(pEmpty.finishReason).toBe("stop");
    expect(await drain(reconstructStream(pEmpty.head, pEmpty.reader))).toBe(emptyFrames.join(""));

    const contentFrames = [ROLE, CONTENT, EMPTY_STOP, DONE];
    const pContent = await peekStreamForContent(sseStream(contentFrames));
    expect(pContent.outcome).toBe("content");
    expect(await drain(reconstructStream(pContent.head, pContent.reader))).toBe(
      contentFrames.join(""),
    );
  });

  it("reports empty with content_filter so callers do not retry", async () => {
    const p = await peekStreamForContent(sseStream([ROLE, FILTER_STOP, DONE]));
    expect(p.outcome).toBe("empty");
    expect(isNoRetryFinish(p.finishReason)).toBe(true);
  });

  it("commits immediately on a reasoning frame without waiting for content", async () => {
    const p = await settleUnderFakeClock(async () => {
      const res = await peekStreamForContent(
        sseStream([ROLE, REASONING, CONTENT, DONE], [0, 0, 5000]),
        { deadlineMs: 10_000 },
      );
      res.reader.cancel().catch(() => {});
      return res;
    });
    expect(p.outcome).toBe("content");
    expect(p.timedOut).toBe(false);
  });

  it("fails open at deadline and preserves the delayed content frame byte-faithfully", async () => {
    const frames = [ROLE, CONTENT, EMPTY_STOP, DONE];
    const { p, out } = await settleUnderFakeClock(async () => {
      const peek = await peekStreamForContent(sseStream(frames, [0, 200]), { deadlineMs: 30 });
      const rebuilt = reconstructStream(peek.head, peek.reader, peek.pendingRead);
      return { p: peek, out: await drain(rebuilt) };
    });
    expect(p.outcome).toBe("content");
    expect(p.timedOut).toBe(true);
    expect(out).toBe(frames.join(""));
  });

  it("detects content on a final line without a trailing newline", async () => {
    const p = await peekStreamForContent(sseStream([ROLE, CONTENT.trim()]));
    expect(p.outcome).toBe("content");
  });
});

describe("combo fall-through per client format (real combo.js + streaming pipeline)", async () => {
  const { createStreamController } = await import("../../open-sse/utils/streamHandler.js");
  const { handleStreamingResponse, buildOnStreamComplete } =
    await import("../../open-sse/handlers/chatCore/streamingHandler.js");
  const { handleComboChat } = await import("../../open-sse/services/combo.js");
  const { initTranslators } = await import("../../open-sse/translator/index.js");
  const { FORMATS } = await import("../../open-sse/translator/formats.js");
  initTranslators();

  const LOG = {
    line: vi.fn(),
    errorLine: vi.fn(),
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  };
  const memberResponse = async (frames, sourceFormat, targetFormat, model) => {
    const body = { model, stream: true, messages: [{ role: "user", content: "hi" }] };
    const { onStreamComplete, streamDetailId } = buildOnStreamComplete({
      provider: "openai",
      model,
      connectionId: "conn",
      apiKey: "sk-x",
      requestStartTime: Date.now(),
      body,
      stream: true,
      clientRawRequest: { endpoint: "/v1/chat/completions" },
      redact: (value) => value,
      requestSecrets: () => [],
      reqTag: "t",
      log: LOG,
    });
    const res = await handleStreamingResponse({
      providerResponse: new Response(sseStream(frames), {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      }),
      provider: "openai",
      model,
      sourceFormat,
      targetFormat,
      body,
      stream: true,
      requestStartTime: Date.now(),
      connectionId: "conn",
      apiKey: "sk-x",
      streamController: createStreamController({ log: LOG, provider: "openai", model }),
      redact: (value) => value,
      onStreamComplete,
      streamDetailId,
      reqTag: "t",
      log: LOG,
    });
    return res.response;
  };

  async function combo(
    memberFrames,
    { sourceFormat = FORMATS.OPENAI, targetFormat = FORMATS.OPENAI } = {},
  ) {
    const tried = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: memberFrames.map((_, i) => `openai/m${i}`),
      handleSingleModel: async (_b, m) => {
        tried.push(m);
        return memberResponse(memberFrames[Number(m.slice(-1))], sourceFormat, targetFormat, m);
      },
      log: LOG,
      comboName: `c-${Math.random()}`,
      comboStrategy: "fallback",
    });
    return { out: await res.text(), tried };
  }

  const C = (t) =>
    `data: {"id":"x","choices":[{"index":0,"delta":{"content":"${t}"},"finish_reason":null}]}\n\n`;
  const TOOL = `data: {"id":"xxxxxxxxxx","choices":[{"index":0,"delta":{"tool_calls":[{"index":0,"id":"call_1","type":"function","function":{"name":"f","arguments":"{}"}}]},"finish_reason":null}]}\n\n`;
  const STOP = `data: {"id":"x","choices":[{"index":0,"delta":{},"finish_reason":"stop"}]}\n\n`;

  const clients = [
    ["OpenAI chat", { sourceFormat: FORMATS.OPENAI }],
    ["Anthropic Messages", { sourceFormat: FORMATS.CLAUDE }],
    ["OpenAI Responses", { sourceFormat: FORMATS.OPENAI_RESPONSES }],
  ];

  describe.each(clients)("%s client", (_name, fmt) => {
    it("commits a good first member without calling the fallback", async () => {
      const { out, tried } = await combo(
        [
          [ROLE, C("from-m0"), STOP, DONE],
          [ROLE, C("from-m1"), STOP, DONE],
        ],
        fmt,
      );
      expect(tried).toEqual(["openai/m0"]);
      expect(out).toContain("from-m0");
    });

    it("falls through from an empty first member to the second member", async () => {
      const { out, tried } = await combo(
        [
          [ROLE, STOP, DONE],
          [ROLE, C("from-m1"), STOP, DONE],
        ],
        fmt,
      );
      expect(tried).toEqual(["openai/m0", "openai/m1"]);
      expect(out).toContain("from-m1");
    });

    it("falls through from a zero-byte first member to the second member", async () => {
      const { out, tried } = await combo([[], [ROLE, C("from-m1"), STOP, DONE]], fmt);
      expect(tried).toEqual(["openai/m0", "openai/m1"]);
      expect(out).toContain("from-m1");
    });

    it("tries every member and returns the last when all are empty", async () => {
      const { out, tried } = await combo(
        [
          [ROLE, STOP, DONE],
          [ROLE, STOP, DONE],
        ],
        fmt,
      );
      expect(tried).toEqual(["openai/m0", "openai/m1"]);
      expect(out).not.toContain("from-m");
    });

    it("treats a tool call or reasoning frame as committing the first member", async () => {
      expect(
        (
          await combo(
            [
              [ROLE, TOOL, DONE],
              [ROLE, C("from-m1"), STOP, DONE],
            ],
            fmt,
          )
        ).tried,
      ).toEqual(["openai/m0"]);
      expect(
        (
          await combo(
            [
              [ROLE, REASONING, STOP, DONE],
              [ROLE, C("from-m1"), STOP, DONE],
            ],
            fmt,
          )
        ).tried,
      ).toEqual(["openai/m0"]);
    });
  });

  describe("OpenAI Responses passthrough", () => {
    const RESP = { sourceFormat: FORMATS.OPENAI_RESPONSES, targetFormat: FORMATS.OPENAI_RESPONSES };
    const rev = (o) => `event: ${o.type}\ndata: ${JSON.stringify(o)}\n\n`;
    const CREATED = rev({
      type: "response.created",
      response: { id: "resp_1", status: "in_progress", output: [] },
    });
    const COMPLETED = rev({
      type: "response.completed",
      response: { id: "resp_1", status: "completed" },
    });
    const TEXT = (t) =>
      rev({
        type: "response.output_text.delta",
        item_id: "msg_1",
        output_index: 0,
        content_index: 0,
        delta: t,
      });
    const FILTERED = rev({
      type: "response.incomplete",
      response: {
        id: "resp_1",
        status: "incomplete",
        incomplete_details: { reason: "content_filter" },
      },
    });

    it("falls through on empty or zero-byte first member and preserves content_filter without retry", async () => {
      const fall = await combo(
        [
          [CREATED, COMPLETED],
          [CREATED, TEXT("from-m1"), COMPLETED],
        ],
        RESP,
      );
      expect(fall.tried).toEqual(["openai/m0", "openai/m1"]);
      expect(fall.out).toContain("from-m1");

      const zero = await combo([[], [CREATED, TEXT("from-m1"), COMPLETED]], RESP);
      expect(zero.tried).toEqual(["openai/m0", "openai/m1"]);
      expect(zero.out).not.toContain("response.failed");

      const filtered = await combo(
        [
          [CREATED, FILTERED],
          [CREATED, TEXT("from-m1"), COMPLETED],
        ],
        RESP,
      );
      expect(filtered.tried).toEqual(["openai/m0"]);
      expect(filtered.out).toContain('"reason":"content_filter"');
    });
  });
});

describe("combo stops when the client disconnects", async () => {
  const { handleComboChat } = await import("../../open-sse/services/combo.js");
  const LOG = { info: vi.fn(), warn: vi.fn() };
  const SSE = { "Content-Type": "text/event-stream" };

  it("cancels the held stream without calling the next member on abort during peek", async () => {
    const ctrl = new AbortController();
    let cancelled = false;
    const tried = [];
    const hanging = () =>
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(enc.encode(ROLE));
          },
          cancel() {
            cancelled = true;
          },
        }),
        { status: 200, headers: SSE },
      );
    const res = await settleUnderFakeClock(async () => {
      setTimeout(() => ctrl.abort(), 20);
      return handleComboChat({
        body: { messages: [{ role: "user", content: "hi" }] },
        models: ["openai/m0", "openai/m1"],
        handleSingleModel: async (_b, m) => {
          tried.push(m);
          return hanging();
        },
        log: LOG,
        comboName: `abort-${Math.random()}`,
        comboStrategy: "fallback",
        signal: ctrl.signal,
      });
    });
    expect(tried).toEqual(["openai/m0"]);
    expect(res.status).toBe(499);
    await Promise.resolve();
    expect(cancelled).toBe(true);
  });

  it("does not advance to the next member once the client is gone", async () => {
    const ctrl = new AbortController();
    const tried = [];
    const res = await handleComboChat({
      body: { messages: [{ role: "user", content: "hi" }] },
      models: ["openai/m0", "openai/m1"],
      handleSingleModel: async (_b, m) => {
        tried.push(m);
        ctrl.abort();
        return Response.json({ error: { message: "upstream down" } }, { status: 503 });
      },
      log: LOG,
      comboName: `abort2-${Math.random()}`,
      comboStrategy: "fallback",
      signal: ctrl.signal,
    });
    expect(tried).toEqual(["openai/m0"]);
    expect(res.status).toBe(499);
  });

  it("commits a reasoning member on its first thinking frame without waiting for content", async () => {
    const tried = [];
    const res = await settleUnderFakeClock(async () => {
      const r = await handleComboChat({
        body: { messages: [{ role: "user", content: "hi" }] },
        models: ["openai/m0", "openai/m1"],
        handleSingleModel: async (_b, m) => {
          tried.push(m);
          return new Response(sseStream([ROLE, REASONING, CONTENT, DONE], [0, 0, 2000]), {
            status: 200,
            headers: SSE,
          });
        },
        log: LOG,
        comboName: `think-${Math.random()}`,
        comboStrategy: "fallback",
      });
      r.body.cancel().catch(() => {});
      return r;
    });
    expect(res.status).toBe(200);
    expect(tried).toEqual(["openai/m0"]);
  });
});
