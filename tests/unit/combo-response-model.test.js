import { beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { fetchMock, saveRequestUsageMock } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  saveRequestUsageMock: vi.fn(async () => {}),
}));

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
  saveRequestUsage: saveRequestUsageMock,
  trackPendingRequest: vi.fn(),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: fetchMock,
  proxyAwareFetch: fetchMock,
}));

const { rewriteResponseModel } = await import("../../open-sse/services/comboResponseModel.js");
const { handleChat } = await import("@/sse/handlers/chat.js");
const db = await import("@/lib/db/index.js");
const { restoreClaudeThinking, isKnownClaudeSignature, clearClaudeThinkingStore } =
  await import("../../open-sse/services/claudeThinkingStore.js");

function sseStream(chunks) {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) {
        controller.enqueue(typeof chunk === "string" ? encoder.encode(chunk) : chunk);
      }
      controller.close();
    },
  });
}

function claudeSseResponse(model, { signature = null, toolUseId = null, text = "Hello" } = {}) {
  const events = [
    `event: message_start\ndata: ${JSON.stringify({
      type: "message_start",
      message: {
        id: "msg_1",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        stop_sequence: null,
        usage: { input_tokens: 12, output_tokens: 0 },
      },
    })}\n\n`,
  ];
  let index = 0;
  if (signature) {
    events.push(
      `event: content_block_start\ndata: ${JSON.stringify({
        type: "content_block_start",
        index,
        content_block: { type: "thinking", thinking: "", signature: "" },
      })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: "content_block_delta",
        index,
        delta: { type: "thinking_delta", thinking: "pondering" },
      })}\n\n`,
      `event: content_block_delta\ndata: ${JSON.stringify({
        type: "content_block_delta",
        index,
        delta: { type: "signature_delta", signature },
      })}\n\n`,
      `event: content_block_stop\ndata: ${JSON.stringify({
        type: "content_block_stop",
        index,
      })}\n\n`,
    );
    index += 1;
  }
  if (toolUseId) {
    events.push(
      `event: content_block_start\ndata: ${JSON.stringify({
        type: "content_block_start",
        index,
        content_block: { type: "tool_use", id: toolUseId, name: "get_time", input: {} },
      })}\n\n`,
      `event: content_block_stop\ndata: ${JSON.stringify({
        type: "content_block_stop",
        index,
      })}\n\n`,
    );
    index += 1;
  }
  events.push(
    `event: content_block_start\ndata: ${JSON.stringify({
      type: "content_block_start",
      index,
      content_block: { type: "text", text: "" },
    })}\n\n`,
    `event: content_block_delta\ndata: ${JSON.stringify({
      type: "content_block_delta",
      index,
      delta: { type: "text_delta", text },
    })}\n\n`,
    `event: content_block_stop\ndata: ${JSON.stringify({
      type: "content_block_stop",
      index,
    })}\n\n`,
    `event: message_delta\ndata: ${JSON.stringify({
      type: "message_delta",
      delta: { stop_reason: toolUseId ? "tool_use" : "end_turn", stop_sequence: null },
      usage: { output_tokens: 7 },
    })}\n\n`,
    `event: message_stop\ndata: ${JSON.stringify({ type: "message_stop" })}\n\n`,
  );
  return new Response(sseStream(events), {
    status: 200,
    headers: { "content-type": "text/event-stream; charset=utf-8" },
  });
}

function claudeJsonResponse(model, text = "Hello") {
  const payload = JSON.stringify({
    id: "msg_json_1",
    type: "message",
    role: "assistant",
    model,
    content: [{ type: "text", text }],
    stop_reason: "end_turn",
    stop_sequence: null,
    usage: { input_tokens: 10, output_tokens: 5 },
  });
  return new Response(payload, {
    status: 200,
    headers: {
      "content-type": "application/json",
      "content-length": String(Buffer.byteLength(payload)),
    },
  });
}

function openaiSseResponse(model, text = "Hello") {
  const chunks = [
    `data: ${JSON.stringify({
      id: "chatcmpl-1",
      object: "chat.completion.chunk",
      created: 1700000000,
      model,
      choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
    })}\n\n`,
    `data: ${JSON.stringify({
      id: "chatcmpl-1",
      object: "chat.completion.chunk",
      created: 1700000000,
      model,
      choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
      usage: { prompt_tokens: 8, completion_tokens: 4, total_tokens: 12 },
    })}\n\n`,
    "data: [DONE]\n\n",
  ];
  return new Response(sseStream(chunks), {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

function parseSseData(text) {
  return text
    .split("\n")
    .filter((line) => line.startsWith("data:"))
    .map((line) => line.replace(/^data:\s?/, "").trim())
    .filter((payload) => payload && payload !== "[DONE]")
    .map((payload) => JSON.parse(payload));
}

function caqsSignature(seed) {
  const bytes = (field, payload) => [(field << 3) | 2, payload.length, ...payload];
  const kind = [...Buffer.from("thinking")];
  const channel = [0x08, 16, 0x18, 2, 0x38, 1, ...bytes(8, kind)];
  const container = [...bytes(1, channel), ...bytes(5, Array(32).fill(seed))];
  return Buffer.from([0x08, 4, ...bytes(2, container), 0x18, 1]).toString("base64");
}

describe("rewriteResponseModel", () => {
  it("rewrites Claude message_start across split chunks and CRLF endings", async () => {
    const raw =
      'event: message_start\r\ndata: {"type":"message_start","message":{"id":"m1","model":"claude-opus-5-5"}}\r\n\r\n' +
      'event: content_block_delta\r\ndata: {"type":"content_block_delta","delta":{"type":"text_delta","text":"hi"}}\r\n\r\n';
    const splitAt = raw.indexOf("opus");
    const response = new Response(sseStream([raw.slice(0, splitAt), raw.slice(splitAt)]), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });

    const rewritten = await rewriteResponseModel(response, "combo/studio-lead");
    const body = await rewritten.text();
    const events = parseSseData(body);
    expect(events[0].message.model).toBe("combo/studio-lead");
    expect(events[1].delta.text).toBe("hi");
    expect(body).toContain("\r\n");
  });

  it("rewrites OpenAI Chat Completions and Responses API SSE events", async () => {
    const events = [
      'data: {"type":"response.created","response":{"id":"resp_1","model":"gpt-5.4"}}\n\n',
      'data: {"type":"response.output_text.delta","delta":"ok"}\n\n',
      'data: {"type":"response.completed","response":{"id":"resp_1","model":"gpt-5.4"}}\n\n',
      "data: [DONE]\n\n",
    ];
    const response = new Response(sseStream(events), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });

    const rewritten = await rewriteResponseModel(response, "combo/studio-worker");
    const text = await rewritten.text();
    const parsed = parseSseData(text);
    expect(parsed[0].response.model).toBe("combo/studio-worker");
    expect(parsed[1].delta).toBe("ok");
    expect(parsed[2].response.model).toBe("combo/studio-worker");
    expect(text).toContain("data: [DONE]");
  });

  it("rewrites JSON responses and clears stale content-length", async () => {
    const response = claudeJsonResponse("claude-opus-5-5");
    const rewritten = await rewriteResponseModel(response, "combo/studio-lead");
    expect(rewritten.headers.get("content-length")).toBeNull();
    expect((await rewritten.json()).model).toBe("combo/studio-lead");
  });

  it("passes malformed and non-JSON SSE chunks through unchanged and completes the stream", async () => {
    const chunks = [
      ": keep-alive\n\n",
      'data: {"model": truncated\n\n',
      "data: not-json-at-all\n\n",
      'data: {"id":"c1","model":"gpt-4o","choices":[]}\n\n',
      'data: {"id":"c2","model":"gpt-4o"}',
    ];
    const response = new Response(sseStream(chunks), {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });

    const rewritten = await rewriteResponseModel(response, "combo/studio-lead");
    const text = await rewritten.text();
    expect(text).toContain(": keep-alive");
    expect(text).toContain('data: {"model": truncated');
    expect(text).toContain("data: not-json-at-all");
    expect(text).toContain('"model":"combo/studio-lead"');
    expect(text).toContain('"id":"c2","model":"combo/studio-lead"');
  });

  it("fails open on malformed JSON, non-object JSON, unreadable bodies, non-2xx, and non-JSON content types", async () => {
    const badJson = new Response("{broken", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    expect(await (await rewriteResponseModel(badJson, "combo/a")).text()).toBe("{broken");

    const arrayJson = new Response("[1,2,3]", {
      status: 200,
      headers: { "content-type": "application/json" },
    });
    expect(await (await rewriteResponseModel(arrayJson, "combo/a")).text()).toBe("[1,2,3]");

    const errorRes = new Response(JSON.stringify({ model: "upstream", error: "fail" }), {
      status: 502,
      headers: { "content-type": "application/json" },
    });
    expect(await rewriteResponseModel(errorRes, "combo/a")).toBe(errorRes);

    const plainText = new Response("hello", {
      status: 200,
      headers: { "content-type": "text/plain" },
    });
    expect(await rewriteResponseModel(plainText, "combo/a")).toBe(plainText);

    const unreadableJson = new Response(
      new ReadableStream({
        pull(controller) {
          controller.error(new Error("read failed"));
        },
      }),
      {
        status: 200,
        headers: { "content-type": "application/json" },
      },
    );
    expect(await rewriteResponseModel(unreadableJson, "combo/a")).toBe(unreadableJson);
  });
});

describe("combo response model through handleChat", () => {
  let claudeConn;

  beforeAll(async () => {
    claudeConn = await db.createProviderConnection({
      provider: "claude",
      authType: "apikey",
      name: "test-claude",
      apiKey: "sk-ant-api03-fake",
      isActive: true,
    });
    await db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "test-openai",
      apiKey: "sk-openai-fake-key",
      isActive: true,
    });
    await db.createProviderConnection({
      provider: "deepseek",
      authType: "apikey",
      name: "test-deepseek",
      apiKey: "sk-deepseek-fake-key",
      isActive: true,
    });
    await db.createCombo({
      name: "studio-lead",
      models: ["claude/claude-opus-5-5", "openai/gpt-4o"],
    });
    await db.createCombo({
      name: "studio-fallback",
      models: ["deepseek/deepseek-chat", "openai/gpt-4o"],
    });
    await db.createCombo({
      name: "studio-fusion",
      models: ["claude/claude-opus-5-5", "openai/gpt-4o"],
    });
    await db.updateSettings({
      requireApiKey: false,
      comboStrategies: {
        "studio-fusion": { fallbackStrategy: "fusion", judgeModel: "claude/claude-opus-5-5" },
      },
      capacityAdapter: {
        enabled: true,
        vision: { enabled: true, models: ["claude/claude-opus-5-5"], strategy: "fallback" },
      },
    });
  });

  beforeEach(() => {
    fetchMock.mockReset();
    saveRequestUsageMock.mockClear();
    clearClaudeThinkingStore();
  });

  it("rewrites streamed Claude combo responses while recording thinking signatures and usage under the upstream model", async () => {
    const signature = caqsSignature(7);
    fetchMock.mockResolvedValueOnce(
      claudeSseResponse("claude-opus-5-5", {
        signature,
        toolUseId: "toolu_combo_1",
        text: "Done.",
      }),
    );

    const req = new Request("http://localhost:20137/v1/messages", {
      method: "POST",
      headers: {
        "content-type": "application/json",
      },
      body: JSON.stringify({
        model: "combo/studio-lead",
        max_tokens: 256,
        stream: true,
        messages: [{ role: "user", content: "hi" }],
      }),
    });

    const res = await handleChat(req);
    expect(res.status).toBe(200);
    const events = parseSseData(await res.text());
    const messageStart = events.find((e) => e.type === "message_start");
    expect(messageStart.message.model).toBe("combo/studio-lead");

    const usageCall = saveRequestUsageMock.mock.calls.at(-1)?.[0];
    expect(usageCall.provider).toBe("claude");
    expect(usageCall.model).toBe("claude-opus-5-5");

    const restoredUpstream = restoreClaudeThinking({
      toolUseIds: ["toolu_combo_1"],
      provider: "claude",
      model: "claude-opus-5-5",
      connectionId: claudeConn.id,
    });
    const restoredCombo = restoreClaudeThinking({
      toolUseIds: ["toolu_combo_1"],
      provider: "claude",
      model: "combo/studio-lead",
      connectionId: claudeConn.id,
    });
    expect(restoredUpstream?.[0]?.blocks?.[0]?.signature).toBe(signature);
    expect(restoredCombo).toBeNull();
    expect(
      isKnownClaudeSignature({ signature, provider: "claude", model: "claude-opus-5-5" }),
    ).toBe(true);
    expect(
      isKnownClaudeSignature({ signature, provider: "claude", model: "combo/studio-lead" }),
    ).toBe(false);
  });

  it("rewrites JSON Claude combo responses and OpenAI combo streams", async () => {
    fetchMock.mockResolvedValueOnce(claudeJsonResponse("claude-opus-5-5", "JSON answer"));
    const jsonRes = await handleChat(
      new Request("http://localhost:20137/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "combo/studio-lead",
          max_tokens: 128,
          stream: false,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
    );
    expect(jsonRes.status).toBe(200);
    expect((await jsonRes.json()).model).toBe("combo/studio-lead");

    fetchMock.mockResolvedValueOnce(claudeSseResponse("claude-opus-5-5", { text: "Streamed" }));
    const openaiRes = await handleChat(
      new Request("http://localhost:20137/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "combo/studio-lead",
          stream: true,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
    );
    expect(openaiRes.status).toBe(200);
    const chunks = parseSseData(await openaiRes.text());
    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      expect(chunk.model).toBe("combo/studio-lead");
    }
  });

  it("keeps the combo name after falling back to the second model", async () => {
    fetchMock.mockImplementation(async (url) => {
      if (String(url).includes("deepseek")) {
        return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
          status: 429,
          headers: { "content-type": "application/json" },
        });
      }
      return openaiSseResponse("gpt-4o", "Fallback answer");
    });

    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    let res;
    try {
      const resPromise = handleChat(
        new Request("http://localhost:20137/v1/chat/completions", {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            model: "combo/studio-fallback",
            stream: true,
            messages: [{ role: "user", content: "hi" }],
          }),
        }),
      );
      await vi.runAllTimersAsync();
      res = await resPromise;
    } finally {
      vi.useRealTimers();
    }
    expect(res.status).toBe(200);
    const chunks = parseSseData(await res.text());
    expect(chunks.length).toBeGreaterThan(0);
    for (const chunk of chunks) {
      expect(chunk.model).toBe("combo/studio-fallback");
    }
    const usageCall = saveRequestUsageMock.mock.calls.at(-1)?.[0];
    expect(usageCall.provider).toBe("openai");
    expect(usageCall.model).toBe("gpt-4o");
  });

  it("rewrites fusion combo responses to the requested combo name", async () => {
    fetchMock
      .mockResolvedValueOnce(claudeJsonResponse("claude-opus-5-5", "Panel A"))
      .mockResolvedValueOnce(
        Response.json({
          id: "chatcmpl-panel",
          object: "chat.completion",
          model: "gpt-4o",
          choices: [{ index: 0, message: { role: "assistant", content: "Panel B" } }],
          usage: { prompt_tokens: 5, completion_tokens: 5, total_tokens: 10 },
        }),
      )
      .mockResolvedValueOnce(claudeJsonResponse("claude-opus-5-5", "Fused final"));

    const res = await handleChat(
      new Request("http://localhost:20137/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "combo/studio-fusion",
          max_tokens: 128,
          stream: false,
          messages: [{ role: "user", content: "compare" }],
        }),
      }),
    );
    expect(res.status).toBe(200);
    expect((await res.json()).model).toBe("combo/studio-fusion");
  });

  it("leaves single-model requests and capacity-adapter swaps reporting the upstream model", async () => {
    fetchMock.mockResolvedValueOnce(claudeJsonResponse("claude-opus-5-5", "Single"));
    const singleRes = await handleChat(
      new Request("http://localhost:20137/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "claude/claude-opus-5-5",
          max_tokens: 128,
          stream: false,
          messages: [{ role: "user", content: "hi" }],
        }),
      }),
    );
    expect(singleRes.status).toBe(200);
    expect((await singleRes.json()).model).toBe("claude-opus-5-5");

    fetchMock.mockResolvedValueOnce(claudeJsonResponse("claude-opus-5-5", "Vision swap"));
    const adapterRes = await handleChat(
      new Request("http://localhost:20137/v1/messages", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model: "deepseek/deepseek-chat",
          max_tokens: 128,
          stream: false,
          messages: [
            {
              role: "user",
              content: [
                {
                  type: "image",
                  source: { type: "base64", media_type: "image/png", data: "iVBORw0KGgo=" },
                },
              ],
            },
          ],
        }),
      }),
    );
    expect(adapterRes.status).toBe(200);
    expect((await adapterRes.json()).model).toBe("claude-opus-5-5");
  });
});
