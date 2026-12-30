import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as fc from "fast-check";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

vi.mock("../../open-sse/services/qoderModels.js", () => ({
  getQoderModelConfig: vi.fn(async () => ({ key: "auto", max_output_tokens: 32 })),
  resolveQoderModels: vi.fn(),
  isQoderPat: () => false,
  resolveQoderCredentials: vi.fn(),
}));

const { QoderExecutor } = await import("../../open-sse/executors/qoder.js");

const credentials = {
  accessToken: "dt-test-token",
  providerSpecificData: { userId: "test-user", machineId: "test-machine" },
};

const frame = (statusCodeValue, body) => `data: ${JSON.stringify({ statusCodeValue, body })}\n\n`;
const okEnvelope = (body) => frame(200, body);
const duplicateErr = '{"code":"103","message":"Duplicate request"}';

function upstream(chunks, { status = 200, keepOpen = false, onCancel } = {}) {
  const cancel = vi.fn(onCancel);
  const response = new Response(
    new ReadableStream({
      start(controller) {
        for (const chunk of chunks) controller.enqueue(new TextEncoder().encode(chunk));
        if (!keepOpen) controller.close();
      },
      cancel,
    }),
    { status, headers: { "Content-Type": "text/event-stream" } },
  );
  return { response, cancel };
}

async function runQoder(
  chunks,
  { messages, status = 200, keepOpen = false, model = "auto", onCancel } = {},
) {
  const up = upstream(chunks, { status, keepOpen, onCancel });
  fetchMock.mockResolvedValueOnce(up.response);
  const result = await new QoderExecutor().execute({
    model,
    body: { messages: messages ?? [{ role: "user", content: "hello" }], max_tokens: 32 },
    stream: true,
    credentials,
  });
  return { ...result, cancel: up.cancel };
}

function parseForwardedChunks(out) {
  return out
    .split("\n\n")
    .map((block) => block.trim())
    .filter((block) => block.startsWith("data:") && !block.includes("[DONE]"))
    .map((block) => JSON.parse(block.slice("data:".length).trim()));
}

beforeEach(() => {
  fetchMock.mockReset();
});

describe("QoderExecutor billing and first-frame error handling", () => {
  it.each([
    [
      "code 112 quota exhausted",
      403,
      '{"code":"112","message":"Quota exhausted","pricingUrl":"https://qoder.sh/pricing"}',
      "112",
    ],
    [
      "code 110 string",
      403,
      '{"code":"110","message":"Billing daily count exceeded"}',
      "Billing daily count exceeded",
    ],
    [
      "code 110 numeric",
      403,
      '{"code":110,"message":"Billing daily count exceeded"}',
      "Billing daily count exceeded",
    ],
    [
      "string status 403",
      "403",
      '{"code":"110","message":"Billing daily count exceeded"}',
      "Billing daily count exceeded",
    ],
    [
      "object body billing",
      403,
      { code: "110", message: "Billing daily count exceeded" },
      "Billing daily count exceeded",
    ],
    [
      "pricingUrl under 402",
      402,
      '{"message":"Payment required","pricingUrl":"https://qoder.sh/pricing"}',
      "Payment required",
    ],
  ])(
    "maps first-frame billing block (%s) to HTTP 403",
    async (_label, statusCodeValue, body, expectedText) => {
      const { response } = await runQoder([frame(statusCodeValue, body)]);
      expect(response.status).toBe(403);
      expect(response.ok).toBe(false);
      const json = await response.json();
      expect(json.error.message).toContain(expectedText);
    },
  );

  it.each([
    ["string body", '{"code":"110","message":"Billing daily count exceeded"}'],
    ["object body", { code: "110", message: "Billing daily count exceeded" }],
  ])(
    "emits structured 403 SSE error chunk for mid-stream billing block (%s)",
    async (_label, billingBody) => {
      const okInner = JSON.stringify({ choices: [{ delta: { content: "hi" } }] });
      const { response } = await runQoder([okEnvelope(okInner), frame(403, billingBody)]);
      const text = await response.text();
      expect(text).not.toContain("[qoder error");
      const errLine = text.split("\n").find((l) => l.includes('"error"'));
      expect(errLine).toBeDefined();
      const errChunk = JSON.parse(errLine.slice(5).trim());
      expect(errChunk.error.status).toBe(403);
      expect(errChunk.error.message).toContain("Billing daily count exceeded");
      expect(errChunk.choices).toBeUndefined();
    },
  );

  it("does not treat assistant text mentioning code 110 as a billing block", async () => {
    const inner = JSON.stringify({
      choices: [{ delta: { content: "error 110 means billing daily count exceeded in docs" } }],
    });
    const { response } = await runQoder([okEnvelope(inner)]);
    expect(response.status).toBe(200);
    const text = await response.text();
    expect(text).toContain("billing daily count exceeded");
    expect(text).not.toContain("[qoder error");
  });

  it.each([
    ["one chunk", [frame(403, duplicateErr)]],
    [
      "fragmented frame",
      [frame(403, duplicateErr).slice(0, 35), frame(403, duplicateErr).slice(35)],
    ],
    ["heartbeat prefix", [": keepalive\r\n\r\n", frame(403, duplicateErr)]],
    [
      "prefix and frame in one chunk",
      [`: keepalive\n\nevent: message\n${frame(403, duplicateErr)}`],
    ],
    ["EOF without newline", [frame(403, duplicateErr).trimEnd()]],
    ["object body", [frame(403, JSON.parse(duplicateErr))]],
  ])("surfaces first-frame duplicate-request error as HTTP 403: %s", async (_name, chunks) => {
    const { response } = await runQoder(chunks);
    expect(response.status).toBe(403);
    expect(response.ok).toBe(false);
    expect(response.headers.get("content-type")).toBe("application/json");
    const body = await response.json();
    expect(body.error.message).toBe(duplicateErr);
    expect(body).not.toHaveProperty("choices");
  });

  it("accepts a first-frame status of 200 even with an error-shaped body", async () => {
    const next = JSON.stringify({ choices: [{ delta: { content: "still streaming" } }] });
    const { response } = await runQoder([okEnvelope(duplicateErr), okEnvelope(next)]);
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("still streaming");
  });

  it("preserves non-billing HTTP error statuses and maps invalid error statuses to 502", async () => {
    for (const status of [401, 429, 500, 503]) {
      const { response } = await runQoder([frame(status, "upstream failure")]);
      expect(response.status).toBe(status);
      expect(await response.json()).toEqual({
        error: { message: "upstream failure", code: status },
      });
    }

    await fc.assert(
      fc.asyncProperty(
        fc.oneof(
          fc.integer({ min: 0, max: 199 }),
          fc.integer({ min: 201, max: 399 }),
          fc.integer({ min: 600, max: 999 }),
          fc.double({ min: 400.1, max: 599.9, noInteger: true, noNaN: true }),
        ),
        async (badStatus) => {
          const { response } = await runQoder([frame(badStatus, "invalid upstream status")]);
          expect(response.status).toBe(502);
        },
      ),
      { numRuns: 20, examples: [[201], [299]] },
    );

    const { response: nonOk } = await runQoder(["not ok"], { status: 500 });
    expect(nonOk.status).toBe(500);
  });

  it("cancels the upstream reader before returning a non-queue first-frame error", async () => {
    let cancelSettled = false;
    const { response, cancel } = await runQoder([frame(500, "upstream failure")], {
      keepOpen: true,
      onCancel: async () => {
        await Promise.resolve();
        cancelSettled = true;
      },
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(cancelSettled).toBe(true);
    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({
      error: { message: "upstream failure", code: 500 },
    });
  });

  it("returns the billing error even when cancelling the upstream rejects", async () => {
    const billingBody = '{"code":"110","message":"Billing daily count exceeded"}';
    const { response, cancel } = await runQoder([frame(403, billingBody)], {
      keepOpen: true,
      onCancel: () => Promise.reject(new Error("stream cancel failed")),
    });
    expect(cancel).toHaveBeenCalledOnce();
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({
      error: { message: billingBody, code: 403 },
    });
  });
});

describe("QoderExecutor SSE streaming and usage coalescing", () => {
  it("replays frames after heartbeat, drains trailing partial lines, strips embedded newlines, and stops after [DONE]", async () => {
    const first = JSON.stringify({ choices: [{ delta: { content: "hello" } }] });
    const second = JSON.stringify({ choices: [{ delta: { content: "world" } }] });
    const { response: hbRes } = await runQoder([
      ": keepalive\n\n",
      okEnvelope(first) + okEnvelope(second) + "data: [DONE]\n\n",
    ]);
    expect(hbRes.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await hbRes.text()).toBe(`data: ${first}\n\ndata: ${second}\n\ndata: [DONE]\n\n`);

    const tail = JSON.stringify({
      choices: [{ delta: { content: "tail" } }],
      finish_reason: "stop",
    });
    const { response: tailRes } = await runQoder([
      `data: ${JSON.stringify({ statusCodeValue: 200, body: tail })}`,
    ]);
    expect(await tailRes.text()).toContain(`data: ${tail}\n\n`);

    const leakInner = JSON.stringify({ choices: [{ delta: { content: "leak" } }] });
    const { response: stopRes } = await runQoder([
      okEnvelope(first) + frame(500, "boom") + okEnvelope(leakInner),
    ]);
    const stopText = await stopRes.text();
    expect(stopText).not.toContain("leak");
    expect((stopText.match(/data: \[DONE\]/g) || []).length).toBe(1);

    const withNewline = '{"choices":[{"delta":{"content":"a\nb"}}]}';
    const { response: nlRes } = await runQoder([okEnvelope(withNewline)]);
    const nlOut = await nlRes.text();
    const dataLine = nlOut
      .split("\n\n")
      .find((l) => l.startsWith("data: ") && !l.includes("[DONE]"));
    expect(() => JSON.parse(dataLine.slice("data: ".length))).not.toThrow();
  });

  it("streams chunks incrementally without waiting for upstream EOF and propagates cancellation", async () => {
    const inner = JSON.stringify({ choices: [{ delta: { content: "hello" } }] });
    const { response, cancel } = await runQoder([": keepalive\n\n", okEnvelope(inner)], {
      keepOpen: true,
    });
    const reader = response.body.getReader();
    try {
      const { value } = await reader.read();
      expect(new TextDecoder().decode(value)).toBe(`data: ${inner}\n\n`);
    } finally {
      await reader.cancel();
    }
    expect(cancel).toHaveBeenCalledOnce();
  });

  it.each([
    ["after a line", (events) => events],
    ["before a line's newline", (events) => events.trimEnd()],
    ["inside a line", (events) => `${events}data: {"statusCodeValue":200,"bo`],
  ])("keeps every part of the answer when the connection breaks %s", async (_position, cut) => {
    const answers = ["The ", "gâtes ", "open."];
    const events = answers
      .map((content) => okEnvelope(JSON.stringify({ choices: [{ delta: { content } }] })))
      .join("");
    const bytes = new TextEncoder().encode(cut(events));
    const insideTheAccent = bytes.indexOf(0xc3) + 1;
    const reads = [bytes.slice(0, insideTheAccent), bytes.slice(insideTheAccent)];
    const body = new ReadableStream({
      pull(controller) {
        const read = reads.shift();
        if (read) controller.enqueue(read);
        else controller.error(new Error("connection reset"));
      },
    });
    fetchMock.mockResolvedValueOnce(new Response(body));

    const { response } = await new QoderExecutor().execute({
      model: "auto",
      body: { messages: [{ role: "user", content: "hello" }] },
      stream: true,
      credentials,
    });

    const chunks = parseForwardedChunks(await response.text());
    expect(chunks.slice(0, -1).map((chunk) => chunk.choices[0].delta.content)).toEqual(answers);
    expect(chunks.at(-1)).toEqual({ error: { message: "connection reset" } });
  });

  it.each([
    ["ends", (controller) => controller.close()],
    ["breaks", (controller) => controller.error(new Error("connection reset"))],
  ])(
    "reports one error when the connection %s after a malformed last line",
    async (_ending, end) => {
      const answer = JSON.stringify({ choices: [{ delta: { content: "The gates" } }] });
      const reads = [okEnvelope(answer), "data: null"];
      const body = new ReadableStream({
        pull(controller) {
          const read = reads.shift();
          if (read) controller.enqueue(new TextEncoder().encode(read));
          else end(controller);
        },
      });
      fetchMock.mockResolvedValueOnce(new Response(body));

      const { response } = await new QoderExecutor().execute({
        model: "auto",
        body: { messages: [{ role: "user", content: "hello" }] },
        stream: true,
        credentials,
      });

      const chunks = parseForwardedChunks(await response.text());
      expect(chunks).toEqual([JSON.parse(answer), { error: { message: expect.any(String) } }]);
    },
  );

  it("prints no error text for a combo with an encrypted endpoint", async () => {
    const printed = vi.spyOn(console, "error").mockImplementation(() => {});
    const answer = JSON.stringify({ choices: [{ delta: { content: "The gates" } }] });
    const refusal = JSON.stringify({ message: "can't answer: open the gates" });
    fetchMock.mockResolvedValueOnce(upstream([okEnvelope(answer), frame(400, refusal)]).response);

    const { response } = await new QoderExecutor().execute({
      model: "auto",
      body: { messages: [{ role: "user", content: "hello" }] },
      stream: true,
      credentials: { ...credentials, inEncryptedCombo: true },
    });

    expect(await response.text()).toContain("open the gates");
    const lines = printed.mock.calls.join("\n");
    printed.mockRestore();
    expect(lines).toContain("error envelope status=400");
    expect(lines).not.toContain("open the gates");
  });

  it("coalesces empty finish-in-delta + usage-only chunks and maps input_tokens aliases", async () => {
    const content = JSON.stringify({
      id: "chatcmpl-qoder-1",
      created: 1700000000,
      model: "auto",
      choices: [{ index: 0, delta: { content: "hi" } }],
    });
    const finish = JSON.stringify({
      id: "chatcmpl-qoder-1",
      choices: [{ index: 0, delta: { content: "", finish_reason: "stop" } }],
    });
    const usage = JSON.stringify({
      id: "chatcmpl-qoder-1",
      choices: [],
      usage: {
        prompt_tokens: 100,
        completion_tokens: 20,
        total_tokens: 120,
        prompt_tokens_details: { cached_tokens: 40 },
      },
    });
    const { response } = await runQoder([
      okEnvelope(content) + okEnvelope(finish) + okEnvelope(usage) + okEnvelope("[DONE]"),
    ]);
    const out = await response.text();
    const chunks = parseForwardedChunks(out);
    const usageChunk = chunks.find((c) => c.usage);
    expect(usageChunk.choices[0].finish_reason).toBe("stop");
    expect(usageChunk.usage).toMatchObject({
      prompt_tokens: 100,
      completion_tokens: 20,
      prompt_tokens_details: { cached_tokens: 40 },
    });
    expect(chunks.some((c) => Array.isArray(c.choices) && c.choices.length === 0)).toBe(false);
    expect((out.match(/data: \[DONE\]/g) || []).length).toBe(1);

    const aliasFinish = JSON.stringify({
      choices: [{ index: 0, delta: { finish_reason: "stop" } }],
    });
    const aliasUsage = JSON.stringify({
      choices: [],
      usage: { input_tokens: 80, output_tokens: 10, cache_read_input_tokens: 25 },
    });
    const { response: aliasRes } = await runQoder([
      okEnvelope(aliasFinish) + okEnvelope(aliasUsage),
    ]);
    const aliasChunks = parseForwardedChunks(await aliasRes.text());
    expect(aliasChunks.find((c) => c.usage).usage).toMatchObject({
      prompt_tokens: 80,
      completion_tokens: 10,
      prompt_tokens_details: { cached_tokens: 25 },
    });
  });
});

describe("QoderExecutor request message normalization", () => {
  it("hoists system prompts, flattens multipart text, preserves images, and stubs non-image files", async () => {
    const done = [okEnvelope("[DONE]")];

    const sysRun = await runQoder(done, {
      messages: [
        { role: "system", content: "rule 1" },
        { role: "system", content: "rule 2" },
        {
          role: "user",
          content: [
            { type: "text", text: "part1" },
            { type: "text", text: "part2" },
          ],
        },
      ],
    });
    const sysPayload = sysRun.transformedBody;
    expect(sysPayload.messages).toHaveLength(1);
    expect(sysPayload.messages[0]).toMatchObject({ role: "user", content: "part1\npart2" });

    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes("upload")) {
        return new Response(JSON.stringify({ url: "https://cdn.qoder.example/uploaded.jpg" }), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      }
      return upstream(done).response;
    });
    const imgRun = await new QoderExecutor().execute({
      model: "auto",
      body: {
        messages: [
          {
            role: "user",
            content: [
              { type: "text", text: "describe" },
              { type: "image_url", image_url: { url: "https://example.com/a.png" } },
              { type: "image", source: { type: "base64", media_type: "image/jpeg", data: "AAAA" } },
              { type: "image_url", image_url: {} },
              { type: "image", source: { type: "base64" } },
            ],
          },
        ],
        max_tokens: 32,
      },
      stream: true,
      credentials,
    });
    const imgContent = imgRun.transformedBody.messages[0].content;
    expect(imgContent).toContainEqual({ type: "text", text: "describe" });
    expect(imgContent).toContainEqual({
      type: "image_url",
      image_url: { url: "https://example.com/a.png" },
    });
    expect(imgContent.some((b) => b.type === "image_url" && b.image_url?.url)).toBe(true);
    fetchMock.mockReset();

    const fileRun = await runQoder(done, {
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "see" },
            {
              type: "file",
              file: { filename: "big.pdf", file_data: "data:application/pdf;base64,AAA" },
            },
          ],
        },
      ],
    });
    expect(fileRun.transformedBody.messages[0].content).toContain("see");
    expect(fileRun.transformedBody.messages[0].content).toContain("big.pdf");
    expect(fileRun.transformedBody.messages[0].content).not.toContain("AAA");
  });
});
