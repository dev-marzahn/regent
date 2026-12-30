import { describe, it, expect } from "vite-plus/test";
import { applyThinking } from "../../open-sse/translator/concerns/thinkingUnified.js";
import { prepareClaudeRequest } from "../../open-sse/translator/formats/claude.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";
import { claudeToOpenAIResponse } from "../../open-sse/translator/response/claude-to-openai.js";
import { cleanPassedThroughRequest } from "../../open-sse/utils/claudePassthrough.js";
import { prepareTranslatedRequest } from "../../open-sse/utils/claudeTranslated.js";
import { createSSETransformStreamWithLogger } from "../../open-sse/utils/stream.js";
import { createResponsesApiTransformStream } from "../../open-sse/transformer/responsesTransformer.js";

describe("context_management in a translated request", () => {
  const makeBody = () => ({
    model: "claude-haiku-5-5",
    max_tokens: 1024,
    context_management: {
      edits: [
        {
          type: "clear_tool_uses_20250919",
          trigger: { type: "input_tokens", value: 100000 },
          keep: { type: "tool_uses", value: 3 },
        },
      ],
    },
    messages: [
      { role: "user", content: "hi" },
      { role: "assistant", content: [{ type: "text", text: "hello" }] },
      { role: "user", content: "continue" },
    ],
  });

  it.each([
    ["opencode-go", false, prepareClaudeRequest],
    ["deepseek", false, prepareClaudeRequest],
    ["claude", true, prepareTranslatedRequest],
    ["anthropic-compatible-someproxy", true, prepareTranslatedRequest],
  ])("provider %s keeps context_management=%s", (provider, kept, prepare) => {
    const out = prepare(makeBody(), provider);
    expect(out.context_management !== undefined).toBe(kept);
    expect(out.messages).toHaveLength(3);
  });
});

describe("a passed-through request with adaptive thinking", () => {
  it.each([
    ["claude-haiku-5-5", true],
    ["claude-haiku-5.5", true],
    ["anthropic/claude-haiku-5-5", true],
    ["claude-haiku-6", true],
    ["claude-sonnet-4-6", true],
    ["claude-haiku-4-5", false],
    ["claude-haiku-4.5", false],
    ["claude-4.5-haiku", false],
    ["claude-haiku-4-5-20251001", false],
    ["claude-3-5-haiku-20241022", false],
    ["claude-3-haiku-20240307", false],
  ])("%s preserves adaptive thinking=%s", (model, keepsAdaptive) => {
    const thinking = { type: "adaptive", display: "summarized" };
    const request = { model, thinking, output_config: { effort: "low" } };
    const out = cleanPassedThroughRequest(request, "claude");
    if (keepsAdaptive) {
      expect(out.thinking).toEqual({ type: "adaptive", display: "summarized" });
      expect(out.output_config).toEqual({ effort: "low" });
    } else {
      expect(out.thinking).toEqual({ type: "enabled", budget_tokens: 10000 });
      expect(out.output_config).toBeUndefined();
    }
  });

  it("a Haiku attempt without effort leaves the effort for the next model of a combo", () => {
    const format = { type: "json_schema", schema: { type: "object" } };
    const clientRequest = { output_config: { effort: "low", format } };

    const [haiku, sonnet] = ["claude-haiku-4-5", "claude-sonnet-4-6"].map((model) =>
      cleanPassedThroughRequest({ ...clientRequest, model }, "claude"),
    );

    expect(haiku.output_config).toEqual({ format });
    expect(sonnet.output_config).toEqual({ effort: "low", format });
    expect(clientRequest.output_config).toEqual({ effort: "low", format });
  });
});

describe("Claude 5.5 request shape (Opus 5.5 and Sonnet 5.5)", () => {
  const prepare = (body) =>
    prepareTranslatedRequest(
      { max_tokens: 1024, messages: [{ role: "user", content: "hi" }], ...body },
      "claude",
    );

  it("Opus 5.5 clamps thinking off to low effort and auto to high without a thinking switch", () => {
    const off = applyThinking("claude", "claude-opus-5-5", { reasoning_effort: "none" }, "claude");
    expect(off.thinking).toBeUndefined();
    expect(off.output_config).toEqual({ effort: "low" });

    const auto = applyThinking(
      "claude",
      "claude-opus-5-5",
      { thinking: { type: "adaptive" } },
      "claude",
    );
    expect(auto.thinking).toBeUndefined();
    expect(auto.output_config).toEqual({ effort: "high" });
  });

  it.each(["xhigh", "max"])(
    "Sonnet 5.5 rewrites disabled thinking to between_tools and sends %s effort as high, leaving the client's own",
    (effort) => {
      const format = { type: "json_schema", schema: { type: "object" } };
      const clientOutputConfig = { effort, format };
      const out = prepare({
        model: "claude-sonnet-5-5",
        thinking: { type: "disabled" },
        output_config: clientOutputConfig,
      });
      expect(out.thinking).toEqual({ type: "between_tools" });
      expect(out.output_config).toEqual({ effort: "high", format });
      expect(clientOutputConfig).toEqual({ effort, format });
    },
  );

  it.each(["claude-opus-5-5", "claude-sonnet-5-5"])(
    "%s downgrades forced tool_choice to auto while preserving disable_parallel_tool_use",
    (model) => {
      expect(prepare({ model, tool_choice: { type: "any" } }).tool_choice).toEqual({
        type: "auto",
      });
      expect(
        prepare({
          model,
          tool_choice: { type: "tool", name: "run", disable_parallel_tool_use: true },
        }).tool_choice,
      ).toEqual({ type: "auto", disable_parallel_tool_use: true });
    },
  );

  it.each([
    ["claude-opus-5", { type: "any" }],
    ["claude-sonnet-5", { type: "any" }],
  ])("%s leaves forced tool_choice and disabled thinking untouched", (model, toolChoice) => {
    const out = prepare({ model, thinking: { type: "disabled" }, tool_choice: toolChoice });
    expect(out.tool_choice).toEqual(toolChoice);
    expect(out.thinking).toEqual({ type: "disabled" });
  });

  it("translates OpenAI and Claude client requests for Opus 5.5 and Sonnet 5.5", () => {
    const opusFromOpenAI = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "claude-opus-5-5",
      {
        model: "claude-opus-5-5",
        reasoning_effort: "none",
        tool_choice: "required",
        tools: [
          {
            type: "function",
            function: { name: "run", parameters: { type: "object", properties: {} } },
          },
        ],
        messages: [{ role: "user", content: "hi" }],
      },
      true,
      null,
      "claude",
    );
    expect(opusFromOpenAI.thinking?.type).not.toBe("disabled");
    expect(opusFromOpenAI.output_config).toEqual({ effort: "low" });
    expect(opusFromOpenAI.tool_choice.type).toBe("auto");

    const sonnetPassthrough = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.CLAUDE,
      "claude-sonnet-5-5",
      {
        model: "claude-sonnet-5-5",
        max_tokens: 1000,
        thinking: { type: "disabled" },
        tool_choice: { type: "any" },
        tools: [{ name: "run", input_schema: { type: "object", properties: {} } }],
        messages: [{ role: "user", content: "hi" }],
      },
      true,
      null,
      "claude",
    );
    expect(sonnetPassthrough.thinking).toEqual({ type: "between_tools" });
    expect(sonnetPassthrough.tool_choice).toEqual({ type: "auto" });

    const sonnetFromOpenAI = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "claude-sonnet-5-5",
      {
        model: "claude-sonnet-5-5",
        reasoning_effort: "none",
        tool_choice: "required",
        tools: [
          {
            type: "function",
            function: { name: "run", parameters: { type: "object", properties: {} } },
          },
        ],
        messages: [{ role: "user", content: "hi" }],
      },
      true,
      null,
      "claude",
    );
    expect(sonnetFromOpenAI.thinking).toEqual({ type: "between_tools" });
    expect(sonnetFromOpenAI.tool_choice.type).toBe("auto");
  });
});

describe("output_config of a Messages request that also sets an effort or thinking", () => {
  const format = {
    type: "json_schema",
    schema: { type: "object", properties: { mood: { type: "string" } }, required: ["mood"] },
  };
  const effort = (level) => ({ output_config: { effort: level, format } });
  const thinking = (config) => ({ thinking: config, output_config: { format } });
  const adaptive = thinking({ type: "adaptive" });
  const budget = thinking({ type: "enabled", budget_tokens: 2048 });
  const off = thinking({ type: "disabled" });

  const sentOutputConfig = (model, provider, request) =>
    translateRequest(
      FORMATS.CLAUDE,
      FORMATS.CLAUDE,
      model,
      structuredClone({
        model,
        max_tokens: 4096,
        messages: [{ role: "user", content: "hi" }],
        ...request,
      }),
      true,
      null,
      provider,
    ).output_config;

  it.each([
    ["claude-sonnet-5-6", "an effort", effort("low"), "low"],
    ["claude-sonnet-5-6", "adaptive thinking", adaptive, "high"],
    ["claude-sonnet-5-6", "a thinking budget", budget, "low"],
    ["claude-opus-5-6", "an effort", effort("low"), "low"],
    ["claude-opus-5-6", "adaptive thinking", adaptive, "high"],
    ["claude-opus-5-6", "a thinking budget", budget, "low"],
    ["claude-opus-5-6", "thinking off", off, "low"],
    ["claude-sonnet-5-6", "minimal effort", effort("minimal"), "low"],
    ["claude-sonnet-4-6", "an effort the model lacks", effort("xhigh"), "high"],
  ])("%s with %s keeps the schema beside the effort", (model, _setting, request, sentEffort) => {
    expect(sentOutputConfig(model, "claude", request)).toEqual({ format, effort: sentEffort });
  });

  it.each([
    ["claude-sonnet-5-6", "thinking off", off],
    ["claude-haiku-4-5", "an effort", effort("low")],
    ["claude-haiku-4-5", "adaptive thinking", adaptive],
    ["claude-haiku-4-5", "a thinking budget", budget],
    ["claude-haiku-4-5", "thinking off", off],
  ])("%s with %s keeps the schema and gets no effort", (model, _setting, request) => {
    expect(sentOutputConfig(model, "claude", request)).toEqual({ format });
  });

  it("sends a model that isn't Claude the effort without the schema", () => {
    expect(sentOutputConfig("MiniMax-M3", "minimax-code", effort("low"))).toEqual({
      effort: "low",
    });
    expect(sentOutputConfig("MiniMax-M3", "minimax-code", off)).toBeUndefined();
  });
});

describe("thinking stream boundaries across OpenAI and Responses", () => {
  const THINKING = "391 factors as 17 times 23, so it's not prime.";
  const ANSWER = "No — 391 = 17 × 23.";

  function claudeThinkingStream({ thinkingText = THINKING, answer = ANSWER } = {}) {
    const thinkingDeltas = thinkingText
      ? [
          {
            type: "content_block_delta",
            index: 0,
            delta: { type: "thinking_delta", thinking: thinkingText },
          },
        ]
      : [];
    return [
      {
        type: "message_start",
        message: {
          id: "msg_1",
          model: "claude-opus-5",
          role: "assistant",
          content: [],
          usage: { input_tokens: 10, output_tokens: 0 },
        },
      },
      {
        type: "content_block_start",
        index: 0,
        content_block: { type: "thinking", thinking: "", signature: "" },
      },
      ...thinkingDeltas,
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "signature_delta", signature: "sig_abc" },
      },
      { type: "content_block_stop", index: 0 },
      { type: "content_block_start", index: 1, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 1, delta: { type: "text_delta", text: answer } },
      { type: "content_block_stop", index: 1 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 20 },
      },
      { type: "message_stop" },
    ];
  }

  function runClaudeToOpenAI(events) {
    const state = {};
    const out = [];
    for (const ev of events) {
      const r = claudeToOpenAIResponse(ev, state);
      if (Array.isArray(r)) out.push(...r);
      else if (r) out.push(r);
    }
    const deltas = out.map((c) => c.choices?.[0]?.delta || {});
    return {
      content: deltas.map((d) => d.content || "").join(""),
      reasoning: deltas.map((d) => d.reasoning_content || "").join(""),
      contentChunks: deltas.map((d) => d.content).filter((c) => c != null),
    };
  }

  async function drain(stream) {
    const reader = stream.getReader();
    const decoder = new TextDecoder();
    let text = "";
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      text += typeof value === "string" ? value : decoder.decode(value, { stream: true });
    }
    return text + decoder.decode();
  }

  function sseStream(chunks) {
    const encoder = new TextEncoder();
    const body = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
    return new ReadableStream({
      start(controller) {
        controller.enqueue(encoder.encode(body));
        controller.close();
      },
    });
  }

  function parseEvents(text) {
    return text
      .split("\n")
      .filter((l) => l.startsWith("data: ") && l.slice(6).trim() !== "[DONE]")
      .map((l) => {
        try {
          return JSON.parse(l.slice(6));
        } catch {
          return null;
        }
      })
      .filter(Boolean);
  }

  function expectReasoningClosedBefore(events, nextItemType) {
    const reasoningDone = events.findIndex(
      (e) => e.type === "response.output_item.done" && e.item?.type === "reasoning",
    );
    const nextAdded = events.findIndex(
      (e) => e.type === "response.output_item.added" && e.item?.type === nextItemType,
    );
    expect(reasoningDone).toBeGreaterThanOrEqual(0);
    expect(nextAdded).toBeGreaterThanOrEqual(0);
    expect(reasoningDone).toBeLessThan(nextAdded);
  }

  it("routes Claude thinking to reasoning_content without leaking <think> markers into content", () => {
    const summarized = runClaudeToOpenAI(claudeThinkingStream());
    expect(summarized.reasoning).toBe(THINKING);
    expect(summarized.content).toBe(ANSWER);
    expect(
      summarized.contentChunks.some((c) => c.includes("<think>") || c.includes("</think>")),
    ).toBe(false);

    const redacted = runClaudeToOpenAI(claudeThinkingStream({ thinkingText: "" }));
    expect(redacted.reasoning).toBe("");
    expect(redacted.content).toBe(ANSWER);
  });

  it("closes reasoning before the message item for Claude upstream via Responses translator", async () => {
    const out = sseStream(claudeThinkingStream()).pipeThrough(
      createSSETransformStreamWithLogger(
        FORMATS.CLAUDE,
        FORMATS.OPENAI_RESPONSES,
        "claude",
        null,
        null,
        "claude-opus-5",
      ),
    );
    const events = parseEvents(await drain(out));
    expectReasoningClosedBefore(events, "message");
    expect(events.find((e) => e.type === "response.reasoning_summary_text.done")?.text).toBe(
      THINKING,
    );
  });

  const messageChunks = [
    {
      id: "c1",
      choices: [{ index: 0, delta: { role: "assistant", reasoning_content: THINKING } }],
    },
    { id: "c1", choices: [{ index: 0, delta: { content: ANSWER } }] },
    { id: "c1", choices: [{ index: 0, delta: {}, finish_reason: "stop" }] },
  ];
  const toolChunks = [
    {
      id: "c2",
      choices: [{ index: 0, delta: { role: "assistant", reasoning_content: THINKING } }],
    },
    {
      id: "c2",
      choices: [
        {
          index: 0,
          delta: {
            tool_calls: [
              {
                index: 0,
                id: "call_1",
                type: "function",
                function: { name: "lookup", arguments: "{}" },
              },
            ],
          },
        },
      ],
    },
    { id: "c2", choices: [{ index: 0, delta: {}, finish_reason: "tool_calls" }] },
  ];

  it.each([
    [
      "Responses translator",
      "message",
      messageChunks,
      (chunks) =>
        sseStream(chunks).pipeThrough(
          createSSETransformStreamWithLogger(
            FORMATS.OPENAI,
            FORMATS.OPENAI_RESPONSES,
            "deepseek",
            null,
            null,
            "deepseek-flash",
          ),
        ),
    ],
    [
      "Responses translator",
      "function_call",
      toolChunks,
      (chunks) =>
        sseStream(chunks).pipeThrough(
          createSSETransformStreamWithLogger(
            FORMATS.OPENAI,
            FORMATS.OPENAI_RESPONSES,
            "deepseek",
            null,
            null,
            "deepseek-flash",
          ),
        ),
    ],
    [
      "responsesTransformer",
      "message",
      messageChunks,
      (chunks) => sseStream(chunks).pipeThrough(createResponsesApiTransformStream(null)),
    ],
    [
      "responsesTransformer",
      "function_call",
      toolChunks,
      (chunks) => sseStream(chunks).pipeThrough(createResponsesApiTransformStream(null)),
    ],
  ])(
    "%s closes reasoning before %s opens",
    async (_pipeline, nextItemType, chunks, buildStream) => {
      const events = parseEvents(await drain(buildStream(chunks)));
      expectReasoningClosedBefore(events, nextItemType);
    },
  );
});
