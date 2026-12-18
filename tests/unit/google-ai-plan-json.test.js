import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  MODEL,
  completed,
  fetchMock,
  lookupCall,
  run,
  sse,
  textStep,
  toolTurn,
  upstream,
} from "./google-ai-plan-fixtures.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

beforeEach(() => fetchMock.mockReset());

describe("google-ai-plan JSON responses", () => {
  it("returns one Gemini response with merged text, thoughts and calls", async () => {
    fetchMock.mockResolvedValue(upstream(toolTurn));
    const { response } = await run({ stream: false });

    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("application/json");
    const json = await response.json();
    expect(json.candidates).toHaveLength(1);
    expect(json.candidates[0]).toMatchObject({ index: 0, finishReason: "STOP" });
    expect(json.candidates[0].content).toEqual({
      role: "model",
      parts: [{ thought: true, text: "plan more" }, { text: "Hello" }, lookupCall],
    });
    expect(json.usageMetadata).toMatchObject({ promptTokenCount: 11, totalTokenCount: 21 });
    expect(json.modelVersion).toBe(MODEL);
  });

  it("keeps thought text and answer text apart when they alternate", async () => {
    fetchMock.mockResolvedValue(
      upstream([
        { event_type: "step.start", index: 0, step: { type: "thought", summary: [{ text: "a" }] } },
        { event_type: "step.stop", index: 0 },
        textStep(1, "b"),
        { event_type: "step.stop", index: 1 },
        { event_type: "step.start", index: 2, step: { type: "thought", summary: [{ text: "c" }] } },
        { event_type: "step.stop", index: 2 },
        completed({ status: "incomplete" }),
      ]),
    );
    const { response } = await run({ stream: false });
    const json = await response.json();
    expect(json.candidates[0].content.parts).toEqual([
      { thought: true, text: "a" },
      { text: "b" },
      { thought: true, text: "c" },
    ]);
    expect(json.candidates[0].finishReason).toBe("MAX_TOKENS");
  });

  it.each([
    ["numeric code", { code: 429, message: "slow" }, 429],
    ["rpc status code", { code: "UNAVAILABLE", message: "down" }, 503],
    ["rpc status field", { status: "DEADLINE_EXCEEDED", message: "late" }, 504],
    ["out of range code", { code: 99, message: "odd" }, 502],
    ["missing code", { message: "plain" }, 502],
  ])("maps a stream error with %s to its HTTP status", async (_name, error, status) => {
    fetchMock.mockResolvedValue(upstream([textStep(0, "x"), { event_type: "error", error }]));
    const { response } = await run({ stream: false });
    expect(response.status).toBe(status);
    expect((await response.json()).error).toMatchObject(error);
  });

  it("uses a default error when the error event carries none", async () => {
    fetchMock.mockResolvedValue(upstream([{ event_type: "error" }]));
    const { response } = await run({ stream: false });
    expect(response.status).toBe(502);
    expect((await response.json()).error.message).toBe("Google AI plan stream error");
  });

  it("describes unknown interaction statuses", async () => {
    fetchMock.mockResolvedValue(upstream([completed({ status: "cancelled" })]));
    const { response } = await run({ stream: false });
    expect(response.status).toBe(502);
    expect((await response.json()).error).toMatchObject({
      code: 502,
      message: 'Google AI plan interaction ended with status "cancelled"',
    });
  });

  it("describes a missing interaction status", async () => {
    fetchMock.mockResolvedValue(upstream([{ event_type: "interaction.completed" }]));
    const { response } = await run({ stream: false });
    expect(response.status).toBe(502);
    expect((await response.json()).error.message).toContain('status "unknown"');
  });

  it("fails when the stream ends before completion", async () => {
    fetchMock.mockResolvedValue(upstream([textStep(0, "half")]));
    const { response } = await run({ stream: false });
    expect(response.status).toBe(502);
    expect((await response.json()).error.message).toContain(
      "ended before the interaction completed",
    );
  });

  it("ignores non-object events", async () => {
    fetchMock.mockResolvedValue(
      new Response(`data: null\n\ndata: 5\n\n${sse([completed()])}`, { status: 200 }),
    );
    const { response } = await run({ stream: false });
    expect(response.status).toBe(200);
  });
});

describe("google-ai-plan JSON responses on an open transport", () => {
  it(
    "answers and releases the upstream once the interaction completes",
    { timeout: 2000 },
    async () => {
      const cancel = vi.fn();
      const body = new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(sse([textStep(0, "done"), completed()])));
        },
        cancel,
      });
      fetchMock.mockResolvedValue(new Response(body, { status: 200 }));

      const { response } = await run({ stream: false });
      expect(response.status).toBe(200);
      expect((await response.json()).candidates[0].content.parts).toEqual([{ text: "done" }]);
      expect(cancel).toHaveBeenCalledOnce();
    },
  );
});
