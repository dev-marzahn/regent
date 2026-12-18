import * as fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const { CodexExecutor } = await import("../../open-sse/executors/codex.js");

function sseResponse(text) {
  const encoder = new TextEncoder();
  return new Response(
    new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(text));
        controller.close();
      },
    }),
    { status: 200, headers: { "Content-Type": "text/event-stream" } },
  );
}

beforeEach(() => fetchMock.mockReset());

describe("Codex fast tier, workspace header, and SSE capacity fallback", () => {
  it("maps fast service tier to priority, max reasoning to xhigh, and sends workspace header", () => {
    const executor = new CodexExecutor();
    const body = executor.transformRequest(
      "gpt-reserve",
      {
        model: "gpt-reserve",
        input: "hi",
        reasoning_effort: "max",
        service_tier: "fast",
      },
      true,
      {},
    );
    expect(body.service_tier).toBe("priority");
    expect(body.reasoning.effort).toBe("xhigh");

    const headers = executor.buildHeaders({
      accessToken: "token",
      connectionId: "conn_1",
      providerSpecificData: { chatgptAccountId: "acct_1" },
    });
    expect(headers["ChatGPT-Account-ID"]).toBe("acct_1");
  });

  it("turns a 200-SSE model-capacity error into an immediate 503 response without retrying", async () => {
    fetchMock.mockResolvedValueOnce(
      sseResponse(
        [
          "event: error",
          'data: {"error":{"message":"Selected model is at capacity. Please try a different model."}}',
          "",
        ].join("\n"),
      ),
    );

    const { response } = await new CodexExecutor().execute({
      model: "gpt-5.6-terra",
      body: { model: "gpt-5.6-terra", input: "hi" },
      stream: true,
      credentials: { accessToken: "tok" },
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(503);
    expect(await response.text()).toContain(
      "Selected model is at capacity. Please try a different model.",
    );
  });

  it("reassembles normal SSE streams intact after peeking", async () => {
    const text = [
      "event: response.output_text.delta",
      'data: {"type":"response.output_text.delta","delta":"OK"}',
      "",
    ].join("\n");
    fetchMock.mockResolvedValueOnce(sseResponse(text));

    const { response } = await new CodexExecutor().execute({
      model: "gpt-5.6-terra",
      body: { model: "gpt-5.6-terra", input: "hi" },
      stream: true,
      credentials: { accessToken: "tok" },
    });

    expect(response.status).toBe(200);
    await expect(response.text()).resolves.toBe(text);
  });
});

describe("Codex reasoning normalization", () => {
  it("normalizes model reasoning efforts across GPT-5.6 variants and resolves review models first", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(
          ["gpt-5.6-sol", "max", "max"],
          ["gpt-5.6-sol", "ultra", "ultra"],
          ["gpt-5.6-terra", "max", "max"],
          ["gpt-5.6-terra", "ultra", "ultra"],
          ["gpt-5.6-luna", "max", "max"],
          ["gpt-5.6-luna", "ultra", "max"],
        ),
        ([model, effort, expected]) => {
          const body = new CodexExecutor().transformRequest(
            model,
            { model, input: "hi", reasoning: { effort } },
            true,
            {},
          );
          expect(body.reasoning.effort).toBe(expected);
        },
      ),
    );

    const review = new CodexExecutor().transformRequest(
      "gpt-5.6-terra-review",
      { model: "gpt-5.6-terra-review", input: "hi", reasoning_effort: "ultra" },
      true,
      {},
    );
    expect(review.model).toBe("gpt-5.6-terra");
    expect(review.reasoning.effort).toBe("ultra");
  });
});
