import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { proxyAwareFetchMock } = vi.hoisted(() => ({ proxyAwareFetchMock: vi.fn() }));

vi.mock("@/lib/usageDb.js", async () =>
  (await import("./helpers/requestBackgroundWork.js")).usageDbWithoutStorage(),
);
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: proxyAwareFetchMock,
}));

const { getProviderModels } = await import("../../open-sse/config/providerModels.js");
const { getCapabilitiesForModel } = await import("../../open-sse/providers/capabilities.js");
const { getPricingForModel } = await import("../../open-sse/providers/pricing.js");
const { getThinkingLevels } = await import("../../open-sse/providers/thinkingLevels.js");
const { claudeHeadersFor } = await import("../../open-sse/utils/claudeCodeHeaders.js");
const { translateRequest } = await import("../../open-sse/translator/index.js");
const { FORMATS } = await import("../../open-sse/translator/formats.js");
const { handleChatCore } = await import("../../open-sse/handlers/chatCore.js");

function claudeSseResponse(model, usage) {
  const events = [
    {
      type: "message_start",
      message: {
        id: "msg_opus56",
        type: "message",
        role: "assistant",
        model,
        content: [],
        stop_reason: null,
        usage: {
          input_tokens: usage.input_tokens,
          cache_read_input_tokens: usage.cache_read_input_tokens,
          cache_creation_input_tokens: usage.cache_creation_input_tokens,
          cache_creation: usage.cache_creation,
          output_tokens: 0,
        },
      },
    },
    { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
    { type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "ok" } },
    { type: "content_block_stop", index: 0 },
    {
      type: "message_delta",
      delta: { stop_reason: "end_turn", stop_sequence: null },
      usage: { output_tokens: usage.output_tokens },
    },
    { type: "message_stop" },
  ];
  const payload = events.map((ev) => `event: ${ev.type}\ndata: ${JSON.stringify(ev)}\n\n`).join("");
  return new Response(payload, {
    status: 200,
    headers: { "content-type": "text/event-stream" },
  });
}

describe("Claude Opus 5.6", () => {
  beforeEach(() => {
    proxyAwareFetchMock.mockReset();
  });

  it("matches Opus 5.5 capabilities, thinking levels, and beta flags", () => {
    const caps56 = getCapabilitiesForModel("claude", "claude-opus-5-6");
    const caps55 = getCapabilitiesForModel("claude", "claude-opus-5-5");
    expect(caps56).toEqual(caps55);
    expect(caps56).toMatchObject({
      vision: true,
      pdf: true,
      reasoning: true,
      search: true,
      thinkingFormat: "claude-adaptive",
      thinkingCanDisable: false,
      forcedToolChoice: false,
      contextWindow: 1000000,
      maxOutput: 128000,
    });

    expect(getThinkingLevels("claude", "claude-opus-5-6")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
    expect(getThinkingLevels("claude", "claude-opus-5-6")).toEqual(
      getThinkingLevels("claude", "claude-opus-5-5"),
    );

    const betaOf = (model) =>
      claudeHeadersFor("claude", model, {}, null)["Anthropic-Beta"].split(",");
    const beta56 = betaOf("claude-opus-5-6");
    const beta55 = betaOf("claude-opus-5-5");
    expect(beta56).toEqual(beta55);
    expect(beta56).toContain("per-turn-control-2026-07-01");
    expect(beta56).toContain("effort-2025-11-24");
  });

  it("prices Opus 5.6 at Anthropic's published rates and leaves Opus 5.5 unchanged", () => {
    const expected = {
      input: 4,
      output: 20,
      cached: 0.2,
      reasoning: 20,
      cache_creation: 5,
      cache_creation_1h: 8,
    };
    const rates56 = getPricingForModel("anthropic", "claude-opus-5-6");
    const rates55 = getPricingForModel("anthropic", "claude-opus-5-5");
    expect(rates56).toEqual(expected);
    expect(getPricingForModel("claude", "claude-opus-5-6")).toEqual(expected);
    expect(rates55).toEqual(expected);
  });

  it("applies Opus 5.5 thinking and forced tool_choice rules to Opus 5.6 requests", () => {
    const clientBody = {
      reasoning_effort: "none",
      tool_choice: "required",
      tools: [
        {
          type: "function",
          function: { name: "lookup", parameters: { type: "object", properties: {} } },
        },
      ],
      messages: [{ role: "user", content: "hi" }],
    };

    const out56 = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "claude-opus-5-6",
      { model: "claude-opus-5-6", ...clientBody },
      true,
      null,
      "claude",
    );
    const out55 = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "claude-opus-5-5",
      { model: "claude-opus-5-5", ...clientBody },
      true,
      null,
      "claude",
    );

    expect(out56.thinking).toBeUndefined();
    expect(out56.output_config).toEqual({ effort: "low" });
    expect(out56.tool_choice).toEqual({ type: "auto" });
    expect(out55.thinking).toBeUndefined();
    expect(out55.output_config).toEqual({ effort: "low" });
    expect(out55.tool_choice).toEqual({ type: "auto" });
  });

  it("routes an Opus 5.6 chat request to the upstream with Anthropic's model id and headers", async () => {
    const models = getProviderModels("cc");
    const opus56 = models.find((m) => m.id === "claude-opus-5-6");
    expect(opus56).toBeDefined();
    expect(models.some((m) => m.id === "claude-opus-5-5")).toBe(true);

    let captured;
    proxyAwareFetchMock.mockImplementation(async (url, init) => {
      captured = {
        url: String(url),
        headers: init.headers,
        body: JSON.parse(init.body),
      };
      return claudeSseResponse(opus56.id, {
        input_tokens: 10_000,
        cache_read_input_tokens: 40_000,
        cache_creation_input_tokens: 0,
        output_tokens: 15_000,
      });
    });

    const result = await handleChatCore({
      body: {
        model: opus56.id,
        stream: true,
        reasoning_effort: "high",
        messages: [{ role: "user", content: "ping" }],
      },
      modelInfo: { provider: "claude", model: opus56.id },
      credentials: { apiKey: "sk-ant-test" },
      connectionId: "conn-opus-5-6",
    });

    expect(result.success).toBe(true);
    expect(captured.url).toBe("https://api.anthropic.com/v1/messages?beta=true");
    expect(captured.body.model).toBe("claude-opus-5-6");
    expect(captured.body.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(captured.body.output_config).toEqual({ effort: "high" });
    expect(captured.headers["Anthropic-Beta"].split(",")).toContain("per-turn-control-2026-07-01");
    expect(captured.headers["Anthropic-Beta"].split(",")).toContain("effort-2025-11-24");

    const text = await result.response.text();
    expect(text).toContain("ok");
  });
});
