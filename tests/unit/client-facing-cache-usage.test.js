import { beforeEach, describe, expect, it, vi } from "vite-plus/test";
import * as fc from "fast-check";

const { fetchMock, saveRequestUsage, appendRequestLog, saveRequestDetail } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  saveRequestUsage: vi.fn(async () => {}),
  appendRequestLog: vi.fn(async () => {}),
  saveRequestDetail: vi.fn(async () => {}),
}));

vi.mock("@/lib/usageDb.js", () => ({
  appendRequestLog,
  saveRequestDetail,
  saveRequestUsage,
  trackPendingRequest: vi.fn(),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: fetchMock,
  proxyAwareFetch: fetchMock,
}));

const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");
const { formatDoneLine } = await import("../../open-sse/handlers/chatCore/requestDetail.js");
const { handleForcedSSEToJson } = await import("../../open-sse/handlers/chatCore/sseToJsonHandler.js");
const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { claudeToOpenAIResponse } = await import("../../open-sse/translator/response/claude-to-openai.js");
const { canonicalizeUsage, formatClientUsage, stripClientUsage } = await import(
  "../../open-sse/utils/usageTracking.js"
);

const CLAUDE_USAGE = {
  input_tokens: 1000,
  output_tokens: 20,
  cache_read_input_tokens: 900,
  cache_creation_input_tokens: 50,
};

const OPENAI_USAGE = {
  prompt_tokens: 1950,
  completion_tokens: 20,
  total_tokens: 1970,
  prompt_tokens_details: {
    cached_tokens: 900,
    cache_creation_tokens: 50,
  },
};

const EXPECTED_OPENAI = {
  prompt_tokens: 1950,
  completion_tokens: 20,
  total_tokens: 1970,
  prompt_tokens_details: {
    cached_tokens: 900,
    cache_creation_tokens: 50,
  },
};

const EXPECTED_RESPONSES = {
  input_tokens: 1950,
  output_tokens: 20,
  total_tokens: 1970,
  input_tokens_details: {
    cached_tokens: 900,
  },
};

const EXPECTED_CLAUDE = {
  input_tokens: 1000,
  output_tokens: 20,
  cache_read_input_tokens: 900,
  cache_creation_input_tokens: 50,
};

const EXPECTED_CANONICAL = {
  prompt_tokens: 1950,
  completion_tokens: 20,
  total_tokens: 1970,
  cached_tokens: 900,
  cache_creation_input_tokens: 50,
};

const CLAUDE_MODEL = "claude-sonnet-4-5";
const OPENAI_MODEL = "gpt-4o";

function claudeUpstream(_url, init) {
  const body = JSON.parse(init.body);
  if (!body.stream) {
    return Response.json({
      id: "msg_cache_1",
      type: "message",
      role: "assistant",
      model: CLAUDE_MODEL,
      content: [{ type: "text", text: "ok" }],
      stop_reason: "end_turn",
      stop_sequence: null,
      usage: CLAUDE_USAGE,
    });
  }
  const events = [
    {
      event: "message_start",
      data: {
        type: "message_start",
        message: {
          id: "msg_cache_1",
          type: "message",
          role: "assistant",
          model: CLAUDE_MODEL,
          content: [],
          stop_reason: null,
          stop_sequence: null,
          usage: {
            input_tokens: 1000,
            output_tokens: 1,
            cache_read_input_tokens: 900,
            cache_creation_input_tokens: 50,
          },
        },
      },
    },
    {
      event: "content_block_start",
      data: { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    },
    {
      event: "content_block_delta",
      data: { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    },
    { event: "content_block_stop", data: { type: "content_block_stop", index: 0 } },
    {
      event: "message_delta",
      data: {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 20 },
      },
    },
    { event: "message_stop", data: { type: "message_stop" } },
  ];
  const sse = events.map((e) => `event: ${e.event}\ndata: ${JSON.stringify(e.data)}\n\n`).join("");
  return new Response(sse, { headers: { "content-type": "text/event-stream" } });
}

function openaiUpstream(_url, init) {
  const body = JSON.parse(init.body);
  const base = {
    id: "chatcmpl-cache-1",
    object: "chat.completion.chunk",
    created: 1700000000,
    model: OPENAI_MODEL,
  };
  if (!body.stream) {
    return Response.json({
      ...base,
      object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
      usage: OPENAI_USAGE,
    });
  }
  const chunks = [
    { ...base, choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] },
    { ...base, choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
    { ...base, choices: [], usage: OPENAI_USAGE },
  ];
  const sse = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new Response(sse, { headers: { "content-type": "text/event-stream" } });
}

const CLIENTS = {
  openai: {
    endpoint: "/v1/chat/completions",
    sourceFormat: FORMATS.OPENAI,
    body: (model, stream, extra = {}) => ({
      model,
      stream,
      messages: [{ role: "user", content: "hi" }],
      ...extra,
    }),
  },
  responses: {
    endpoint: "/v1/responses",
    sourceFormat: FORMATS.OPENAI_RESPONSES,
    body: (model, stream) => ({
      model,
      stream,
      input: [{ type: "message", role: "user", content: [{ type: "input_text", text: "hi" }] }],
    }),
  },
  claude: {
    endpoint: "/v1/messages",
    sourceFormat: FORMATS.CLAUDE,
    body: (model, stream) => ({
      model,
      stream,
      max_tokens: 64,
      messages: [{ role: "user", content: "hi" }],
    }),
  },
};

async function callGateway({ client, stream, provider, model, extra = {} }) {
  const spec = CLIENTS[client];
  const body = spec.body(model, stream, extra);
  const result = await handleChatCore({
    body,
    modelInfo: { provider, model },
    credentials: { apiKey: "sk-test-fake" },
    clientRawRequest: { endpoint: spec.endpoint, body, headers: {} },
    connectionId: "conn-cache-test",
    apiKey: "sk-client-test",
    sourceFormatOverride: spec.sourceFormat,
  });
  expect(result.success).toBe(true);
  const text = await result.response.text();
  await new Promise((r) => setImmediate(r));
  return text;
}

function parseOpenAISSE(text) {
  return text
    .split("\n")
    .filter((l) => l.startsWith("data: ") && l !== "data: [DONE]")
    .map((l) => JSON.parse(l.slice(6)));
}

function parseNamedSSE(text) {
  return text
    .split("\n\n")
    .map((block) => {
      const event = block.match(/^event: (.+)$/m)?.[1];
      const data = block.match(/^data: (.+)$/m)?.[1];
      return data && data !== "[DONE]" ? { event, data: JSON.parse(data) } : null;
    })
    .filter(Boolean);
}

const storedUsage = () => saveRequestUsage.mock.calls.at(-1)[0].tokens;

beforeEach(() => {
  fetchMock.mockReset();
  saveRequestUsage.mockClear();
  appendRequestLog.mockClear();
  saveRequestDetail.mockClear();
});

describe("gateway streaming journey with cache usage", () => {
  it.each([
    ["Claude upstream", claudeUpstream, "anthropic", CLAUDE_MODEL],
    ["OpenAI upstream", openaiUpstream, "openai-compatible-chat-cache", OPENAI_MODEL],
  ])("streams OpenAI chat with inclusive cached usage once on the trailer (%s)", async (_label, upstream, provider, model) => {
    fetchMock.mockImplementation(upstream);
    const text = await callGateway({
      client: "openai",
      stream: true,
      provider,
      model,
      extra: { stream_options: { include_usage: true } },
    });
    const chunks = parseOpenAISSE(text);
    const finish = chunks.find((c) => c.choices?.[0]?.finish_reason);
    const trailer = chunks.find((c) => Array.isArray(c.choices) && c.choices.length === 0 && c.usage);
    expect(finish.usage).toBeUndefined();
    expect(trailer.usage).toEqual(EXPECTED_OPENAI);
    expect(chunks.filter((c) => c.usage)).toHaveLength(1);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it.each([
    [
      "Claude upstream",
      claudeUpstream,
      "anthropic",
      CLAUDE_MODEL,
      (claudeEvents) => {
        const start = claudeEvents.find((e) => e.data?.type === "message_start");
        const delta = claudeEvents.find((e) => e.data?.type === "message_delta");
        expect(start.data.message.usage).toMatchObject({
          input_tokens: 1000,
          cache_read_input_tokens: 900,
          cache_creation_input_tokens: 50,
        });
        expect(delta.data.usage).toEqual({ output_tokens: 20 });
      },
    ],
    [
      "OpenAI upstream",
      openaiUpstream,
      "openai-compatible-chat-cache",
      OPENAI_MODEL,
      (claudeEvents) => {
        const delta = claudeEvents.find((e) => e.data?.type === "message_delta");
        expect(delta.data.usage).toEqual(EXPECTED_CLAUDE);
      },
    ],
  ])(
    "translates Responses and Claude clients (stream & non-stream) for %s",
    async (_label, upstream, provider, model, assertClaudeStream) => {
      fetchMock.mockImplementation(upstream);
      const responsesJson = JSON.parse(await callGateway({ client: "responses", stream: false, provider, model }));
      expect(responsesJson.object).toBe("response");
      expect(responsesJson.usage).toEqual(EXPECTED_RESPONSES);

      const responsesSSE = await callGateway({ client: "responses", stream: true, provider, model });
      const completed = parseNamedSSE(responsesSSE).find((e) => e.data?.type === "response.completed");
      expect(completed.data.response.usage).toEqual(EXPECTED_RESPONSES);
      expect(storedUsage()).toEqual(EXPECTED_CANONICAL);

      const claudeJson = JSON.parse(await callGateway({ client: "claude", stream: false, provider, model }));
      expect(claudeJson.usage).toEqual(EXPECTED_CLAUDE);

      const claudeSSE = await callGateway({ client: "claude", stream: true, provider, model });
      assertClaudeStream(parseNamedSSE(claudeSSE));
      expect(storedUsage()).toEqual(EXPECTED_CANONICAL);

      const openaiJson = JSON.parse(await callGateway({ client: "openai", stream: false, provider, model }));
      expect(openaiJson.usage).toEqual(EXPECTED_OPENAI);
      expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
      expect(formatDoneLine({ usage: storedUsage(), latency: { total: 12 } })).toBe(
        "DONE 12ms · IN 1950 (CACHE ↻900 +50) · OUT 20",
      );
    },
  );
});

describe("formatClientUsage, canonicalizeUsage, stripClientUsage, and forced SSE-to-JSON", () => {
  it("round-trips canonical usage across OpenAI, Responses, Claude, and Gemini formats without double-counting", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        fc.integer({ min: 0, max: 50_000 }),
        (uncached, cached, cacheCreation, completion) => {
          const prompt = uncached + cached + cacheCreation;
          const canonical = {
            prompt_tokens: prompt,
            completion_tokens: completion,
            total_tokens: prompt + completion,
            cached_tokens: cached,
            cache_creation_input_tokens: cacheCreation,
          };
          for (const format of [FORMATS.OPENAI, FORMATS.OPENAI_RESPONSES, FORMATS.CLAUDE]) {
            const formatted = formatClientUsage(canonical, format);
            const roundTripped = canonicalizeUsage(formatted);
            expect(roundTripped.prompt_tokens).toBe(prompt);
            expect(roundTripped.completion_tokens).toBe(completion);
            expect(roundTripped.cached_tokens).toBe(cached);
          }
          const geminiFormatted = formatClientUsage(canonical, FORMATS.GEMINI);
          expect(geminiFormatted.promptTokenCount).toBe(prompt);
          expect(geminiFormatted.candidatesTokenCount).toBe(completion);
          if (cached > 0) expect(geminiFormatted.cachedContentTokenCount).toBe(cached);
          expect(formatClientUsage(geminiFormatted, FORMATS.GEMINI)).toEqual(geminiFormatted);
        },
      ),
    );
    expect(formatClientUsage(null, FORMATS.OPENAI)).toBeNull();
  });

  it("canonicalizes Responses usage with nested cached and reasoning tokens", () => {
    expect(
      canonicalizeUsage({
        input_tokens: 1950,
        output_tokens: 20,
        total_tokens: 1970,
        input_tokens_details: { cached_tokens: 900 },
        output_tokens_details: { reasoning_tokens: 7 },
      }),
    ).toEqual({
      prompt_tokens: 1950,
      completion_tokens: 20,
      total_tokens: 1970,
      cached_tokens: 900,
      cache_creation_input_tokens: 0,
      reasoning_tokens: 7,
    });
  });

  it("keeps stripClientUsage as a pure field filter without rewriting prompt counts", () => {
    const chunk = {
      id: "chatcmpl-1",
      choices: [],
      usage: {
        prompt_tokens: 1950,
        completion_tokens: 20,
        total_tokens: 1970,
        cache_read_input_tokens: 900,
        cache_creation_input_tokens: 50,
      },
    };
    expect(stripClientUsage(chunk).usage).toEqual({
      prompt_tokens: 1950,
      completion_tokens: 20,
      total_tokens: 1970,
    });
    expect(
      stripClientUsage({
        type: "message_start",
        message: { usage: { input_tokens: 100, output_tokens: 1, cost_usd: 0.02 } },
      }).message.usage,
    ).toEqual({ input_tokens: 100, output_tokens: 1 });
    expect(
      stripClientUsage({
        type: "response.completed",
        response: { usage: { input_tokens: 100, output_tokens: 5, cost_usd: 0.02 } },
      }).response.usage,
    ).toEqual({ input_tokens: 100, output_tokens: 5 });
    expect(stripClientUsage(null)).toBeNull();
  });

  it("preserves Responses cache and reasoning details in handleForcedSSEToJson for OpenAI and Claude clients", async () => {
    const responsesUsage = {
      input_tokens: 1950,
      output_tokens: 20,
      total_tokens: 1970,
      input_tokens_details: { cached_tokens: 900 },
      output_tokens_details: { reasoning_tokens: 7 },
    };
    const responsesSSE = [
      `event: response.created\ndata: ${JSON.stringify({ type: "response.created", response: { id: "resp_1", created_at: 1700000000, status: "in_progress", output: [] } })}\n\n`,
      `event: response.output_item.done\ndata: ${JSON.stringify({ type: "response.output_item.done", output_index: 0, item: { type: "message", role: "assistant", content: [{ type: "output_text", text: "ok" }] } })}\n\n`,
      `event: response.completed\ndata: ${JSON.stringify({ type: "response.completed", response: { id: "resp_1", status: "completed", usage: responsesUsage } })}\n\n`,
    ].join("");

    const makeRes = () => new Response(responsesSSE, { headers: { "content-type": "text/event-stream" } });

    const openaiRes = await handleForcedSSEToJson({
      traceAttempt: null,
      providerResponse: makeRes(),
      sourceFormat: FORMATS.OPENAI,
      targetFormat: FORMATS.OPENAI_RESPONSES,
      provider: "codex",
      model: "gpt-5",
      body: { model: "gpt-5", messages: [{ role: "user", content: "hi" }] },
      stream: false,
      requestStartTime: Date.now(),
      trackDone: () => {}, redact: (value) => value,
      appendLog: (entry) => appendRequestLog(entry),
    });
    expect((await openaiRes.response.json()).usage).toEqual({
      prompt_tokens: 1950,
      completion_tokens: 20,
      total_tokens: 1970,
      prompt_tokens_details: { cached_tokens: 900 },
      completion_tokens_details: { reasoning_tokens: 7 },
    });
    expect(storedUsage()).toEqual({
      prompt_tokens: 1950,
      completion_tokens: 20,
      total_tokens: 1970,
      cached_tokens: 900,
      cache_creation_input_tokens: 0,
      reasoning_tokens: 7,
    });

    const claudeRes = await handleForcedSSEToJson({
      traceAttempt: null,
      providerResponse: makeRes(),
      sourceFormat: FORMATS.CLAUDE,
      targetFormat: FORMATS.OPENAI_RESPONSES,
      provider: "codex",
      model: "gpt-5",
      body: { model: "gpt-5", messages: [{ role: "user", content: "hi" }] },
      stream: false,
      requestStartTime: Date.now(),
      trackDone: () => {}, redact: (value) => value,
      appendLog: (entry) => appendRequestLog(entry),
    });
    expect((await claudeRes.response.json()).usage).toEqual({
      input_tokens: 1050,
      output_tokens: 20,
      cache_read_input_tokens: 900,
    });
  });

  it("aligns Claude forced-SSE usage with stored canonical usage for cache-exclusive prompt_tokens", async () => {
    const kiroLikeSSE = [
      `data: ${JSON.stringify({ id: "chatcmpl-k1", object: "chat.completion.chunk", created: 1700000000, model: "claude-sonnet-4-5", choices: [{ index: 0, delta: { role: "assistant", content: "ok" }, finish_reason: null }] })}\n\n`,
      `data: ${JSON.stringify({ id: "chatcmpl-k1", object: "chat.completion.chunk", created: 1700000000, model: "claude-sonnet-4-5", choices: [{ index: 0, delta: {}, finish_reason: "stop" }], usage: { prompt_tokens: 1000, completion_tokens: 20, cache_read_input_tokens: 900, cache_creation_input_tokens: 50 } })}\n\n`,
      "data: [DONE]\n\n",
    ].join("");

    const claudeRes = await handleForcedSSEToJson({
      traceAttempt: null,
      providerResponse: new Response(kiroLikeSSE, { headers: { "content-type": "text/event-stream" } }),
      sourceFormat: FORMATS.CLAUDE,
      targetFormat: FORMATS.OPENAI,
      provider: "kiro",
      model: "claude-sonnet-4-5",
      body: { model: "claude-sonnet-4-5", max_tokens: 64, messages: [{ role: "user", content: "hi" }] },
      stream: false,
      requestStartTime: Date.now(),
      trackDone: () => {}, redact: (value) => value,
      appendLog: (entry) => appendRequestLog(entry),
    });

    const claudeBody = await claudeRes.response.json();
    expect(claudeBody.usage).toEqual(EXPECTED_CLAUDE);
    expect(storedUsage()).toEqual(EXPECTED_CANONICAL);
  });

  it("forces message_start placeholder output_tokens to 0 when message_delta omits usage", () => {
    const state = { toolCalls: new Map() };
    claudeToOpenAIResponse(
      {
        type: "message_start",
        message: {
          id: "msg_start_only",
          model: CLAUDE_MODEL,
          usage: {
            input_tokens: 1000,
            output_tokens: 1,
            cache_read_input_tokens: 900,
            cache_creation_input_tokens: 50,
          },
        },
      },
      state,
    );
    const chunks = claudeToOpenAIResponse({ type: "message_delta", delta: { stop_reason: "end_turn" } }, state);
    expect(chunks.at(-1).usage).toEqual({
      prompt_tokens: 1950,
      completion_tokens: 0,
      total_tokens: 1950,
      prompt_tokens_details: { cached_tokens: 900, cache_creation_tokens: 50 },
    });
  });
});
