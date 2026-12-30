import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { InteractionsToGemini } from "../../open-sse/executors/google-ai-plan.js";
import {
  MODEL,
  completed,
  encoder,
  fetchMock,
  parseChunks,
  partsOf,
  readChunks,
  run,
  sse,
  streamTurn,
  textStep,
  upstream,
} from "./google-ai-plan-fixtures.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

beforeEach(() => fetchMock.mockReset());

describe("google-ai-plan streaming responses", () => {
  it("folds interaction events into Gemini SSE chunks", async () => {
    fetchMock.mockResolvedValue(upstream(streamTurn));
    const { response } = await run();

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/event-stream");
    const chunks = await readChunks(response);

    expect(partsOf(chunks)).toEqual([
      { thought: true, text: "plan " },
      { thought: true, text: "more" },
      { text: "Hel" },
      { text: "lo" },
    ]);
    const last = chunks.at(-1);
    expect(last.candidates[0]).toMatchObject({
      finishReason: "STOP",
      content: { role: "model", parts: [] },
    });
    expect(last.usageMetadata).toEqual({
      promptTokenCount: 11,
      cachedContentTokenCount: 2,
      candidatesTokenCount: 7,
      thoughtsTokenCount: 3,
      totalTokenCount: 21,
    });
    expect(new Set(chunks.map((chunk) => chunk.modelVersion))).toEqual(new Set([MODEL]));
    expect(new Set(chunks.map((chunk) => chunk.responseId)).size).toBe(1);
  });

  it("streams a function call with its packed signature", async () => {
    fetchMock.mockResolvedValue(
      upstream([
        {
          event_type: "step.start",
          index: 0,
          step: {
            type: "function_call",
            id: "call-1",
            name: "lookup",
            signature: "ownSig",
            arguments: { city: "Paris" },
          },
        },
        { event_type: "step.stop", index: 0 },
        completed(),
      ]),
    );
    const { response } = await run();
    expect(partsOf(await readChunks(response))).toEqual([
      {
        functionCall: { id: "call-1", name: "lookup", args: { city: "Paris" } },
        thoughtSignature: "gaip1::ownSig",
      },
    ]);
  });

  it("reassembles events split across arbitrary network chunks", async () => {
    const wire = sse([textStep(0, "split"), { event_type: "step.stop", index: 0 }, completed()]);
    const bytes = encoder.encode(`${wire}data: [DONE]\n\nignored line\ndata: {not json}\n\n`);
    const body = new ReadableStream({
      start(controller) {
        for (let at = 0; at < bytes.length; at += 7) controller.enqueue(bytes.slice(at, at + 7));
        controller.close();
      },
    });
    fetchMock.mockResolvedValue(new Response(body, { status: 200 }));

    const { response } = await run();
    expect(partsOf(await readChunks(response))).toEqual([{ text: "split" }]);
  });

  it("parses a final event that has no trailing newline", async () => {
    const wire = `${sse([textStep(0, "tail")])}data: ${JSON.stringify(completed())}`;
    fetchMock.mockResolvedValue(new Response(wire, { status: 200 }));
    const { response } = await run();
    const chunks = await readChunks(response);
    expect(partsOf(chunks)).toEqual([{ text: "tail" }]);
    expect(chunks.at(-1).candidates[0].finishReason).toBe("STOP");
  });

  it("relays events that follow several consecutive events without output", async () => {
    const silent = { event_type: "ping" };
    fetchMock.mockResolvedValue(
      upstream([textStep(0, "a"), silent, silent, textStep(1, "b"), completed()]),
    );
    const { response } = await run();
    expect(await response.text()).toContain('"text":"b"');
  });

  it("infers steps from deltas that arrive without a start event", async () => {
    fetchMock.mockResolvedValue(
      upstream([
        {
          event_type: "step.delta",
          index: 0,
          delta: { type: "thought_summary", content: { text: "why" } },
        },
        {
          event_type: "step.delta",
          index: 0,
          delta: { type: "thought_signature", signature: "lateSig" },
        },
        { event_type: "step.delta", index: 1, delta: { type: "text", text: "answer" } },
        {
          event_type: "step.delta",
          index: 2,
          delta: { type: "arguments_delta", arguments: '{"a":1}' },
        },
        { event_type: "step.delta", index: 3, delta: { type: "unknown" } },
        { event_type: "step.delta", index: 4 },
        { event_type: "step.delta", delta: { type: "text", text: "no index" } },
        { event_type: "step.start", step: { type: "model_output" } },
        { event_type: "step.start", index: 9, step: { type: "unknown_step" } },
        { event_type: "step.stop" },
        { event_type: "step.stop", index: 42 },
        { event_type: "ping" },
        completed(),
      ]),
    );
    const { response } = await run({ stream: false });
    expect((await response.json()).candidates[0].content.parts).toEqual([
      { thought: true, text: "why" },
      { text: "answer" },
      { functionCall: { name: "", args: { a: 1 } }, thoughtSignature: "gaip1:lateSig:" },
    ]);
  });

  it("keeps the first definition of a step index and function-call arguments from the start event", async () => {
    fetchMock.mockResolvedValue(
      upstream([
        {
          event_type: "step.start",
          index: 0,
          step: { type: "function_call", id: "c", name: "tool", arguments: { a: 1 } },
        },
        {
          event_type: "step.start",
          index: 0,
          step: { type: "model_output", content: [{ text: "ignored" }] },
        },
        { event_type: "step.delta", index: 0, delta: { type: "text", text: "ignored" } },
        {
          event_type: "step.delta",
          index: 0,
          delta: { type: "thought_signature", signature: "s" },
        },
        { event_type: "step.stop", index: 0 },
        completed({ status: "requires_action" }),
      ]),
    );
    const { response } = await run();
    const chunks = await readChunks(response);
    expect(partsOf(chunks)).toEqual([
      { functionCall: { id: "c", name: "tool", args: { a: 1 } }, thoughtSignature: "gaip1::s" },
    ]);
    expect(chunks.at(-1).candidates[0].finishReason).toBe("STOP");
  });

  it("closes open steps when the interaction completes and leaves bad arguments empty", async () => {
    fetchMock.mockResolvedValue(
      upstream([
        {
          event_type: "step.start",
          index: 1,
          step: { type: "function_call", id: "b", name: "second" },
        },
        {
          event_type: "step.delta",
          index: 1,
          delta: { type: "arguments_delta", arguments: "[1,2]" },
        },
        {
          event_type: "step.start",
          index: 0,
          step: { type: "function_call", id: "a", name: "first" },
        },
        {
          event_type: "step.delta",
          index: 0,
          delta: { type: "arguments_delta", arguments: "{oops" },
        },
        completed({ status: "incomplete", usage: undefined }),
      ]),
    );
    const { response } = await run();
    const chunks = await readChunks(response);
    expect(partsOf(chunks).map((part) => part.functionCall)).toEqual([
      { id: "a", name: "first", args: {} },
      { id: "b", name: "second", args: {} },
    ]);
    expect(chunks.at(-1).candidates[0].finishReason).toBe("MAX_TOKENS");
    expect(chunks.at(-1).usageMetadata.totalTokenCount).toBe(0);
  });

  it("emits trailing thought signatures that no function call consumed", async () => {
    fetchMock.mockResolvedValue(
      upstream([
        { event_type: "step.start", index: 0, step: { type: "thought", signature: "orphan" } },
        { event_type: "step.stop", index: 0 },
        completed(),
      ]),
    );
    const { response } = await run();
    expect(partsOf(await readChunks(response))).toEqual([{ thoughtSignature: "orphan" }]);
  });

  it("returns a JSON error when the stream fails before any content", async () => {
    fetchMock.mockResolvedValue(
      upstream([
        { event_type: "error", error: { code: "RESOURCE_EXHAUSTED", message: "slow down" } },
      ]),
    );
    const { response } = await run();
    expect(response.status).toBe(429);
    expect(response.headers.get("content-type")).toBe("application/json");
    expect(await response.json()).toEqual({
      error: { code: "RESOURCE_EXHAUSTED", message: "slow down" },
    });
  });

  it("returns a JSON error when the interaction ends in a failed status", async () => {
    fetchMock.mockResolvedValue(
      upstream([completed({ status: "failed", error: { code: 503, message: "backend down" } })]),
    );
    const { response } = await run();
    expect(response.status).toBe(503);
    expect((await response.json()).error.message).toBe("backend down");
  });

  it("sends the error on when a failure arrives after content started", async () => {
    fetchMock.mockResolvedValue(
      upstream([textStep(0, "partial"), { event_type: "error", error: { message: "boom" } }]),
    );
    const { response } = await run();
    expect(response.status).toBe(200);
    const [text, error, ...rest] = parseChunks(await response.text());
    expect(text.candidates[0].content.parts).toEqual([{ text: "partial" }]);
    expect(error).toEqual({ error: { code: 502, message: "boom" } });
    expect(rest).toEqual([]);
  });

  it("reports an unknown error without a message after content started", async () => {
    fetchMock.mockResolvedValue(
      upstream([textStep(0, "partial"), { event_type: "error", error: {} }]),
    );
    const { response } = await run();
    expect(parseChunks(await response.text()).at(-1)).toEqual({
      error: { code: 502, message: "Google AI plan stream error" },
    });
  });

  it("errors the stream when upstream ends before the interaction completes", async () => {
    fetchMock.mockResolvedValue(upstream([textStep(0, "partial")]));
    const { response } = await run();
    await expect(response.text()).rejects.toThrow("ended before the interaction completed");
  });

  it("errors the stream when upstream sends nothing at all", async () => {
    fetchMock.mockResolvedValue(new Response("", { status: 200 }));
    const { response } = await run();
    await expect(response.text()).rejects.toThrow("ended before the interaction completed");
  });

  it("errors the stream when reading upstream fails mid-flight", async () => {
    let sent = false;
    const body = new ReadableStream({
      pull(controller) {
        if (sent) {
          controller.error(new Error("socket reset"));
          return;
        }
        sent = true;
        controller.enqueue(encoder.encode(sse([textStep(0, "partial")])));
      },
    });
    fetchMock.mockResolvedValue(new Response(body, { status: 200 }));
    const { response } = await run();
    await expect(response.text()).rejects.toThrow("socket reset");
  });

  it("closes a silent upstream as soon as the client cancels", { timeout: 2000 }, async () => {
    let upstreamOpen = true;
    const body = new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(sse([textStep(0, "partial")])));
      },
      cancel() {
        upstreamOpen = false;
      },
    });
    fetchMock.mockResolvedValue(new Response(body, { status: 200 }));
    const { response } = await run();
    const reader = response.body.getReader();

    const first = await reader.read();
    expect(JSON.parse(new TextDecoder().decode(first.value).replace(/^data: /, ""))).toMatchObject({
      candidates: [{ content: { parts: [{ text: "partial" }] } }],
    });
    await new Promise((resolve) => setTimeout(resolve, 0));
    await reader.cancel();

    expect(upstreamOpen).toBe(false);
    expect(await reader.read()).toEqual({ value: undefined, done: true });
  });

  it("keeps no emitted parts inside the folder while streaming", () => {
    const sizeAfter = (steps) => {
      const folder = new InteractionsToGemini(MODEL);
      for (let index = 0; index < steps; index += 1) folder.push(textStep(index, "x"));
      return JSON.stringify(folder).length;
    };
    expect(sizeAfter(500)).toBe(sizeAfter(1));
  });

  describe("slow first event", () => {
    beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
    afterEach(() => vi.useRealTimers());

    it("answers with an open stream after the head buffer window and relays later events", async () => {
      let controller;
      const body = new ReadableStream({
        start(c) {
          controller = c;
        },
      });
      fetchMock.mockResolvedValue(new Response(body, { status: 200 }));

      const pending = run();
      await vi.advanceTimersByTimeAsync(15_000);
      const { response } = await pending;
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("text/event-stream");

      controller.enqueue(encoder.encode(sse([textStep(0, "late"), completed()])));
      controller.close();
      expect(partsOf(await readChunks(response))).toEqual([{ text: "late" }]);
    });
  });
});
