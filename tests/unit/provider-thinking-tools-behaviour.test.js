import { describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import {
  applyThinking,
  captureThinking,
} from "../../open-sse/translator/concerns/thinkingUnified.js";
import { prepareClaudeRequest } from "../../open-sse/translator/formats/claude.js";
import { translateRequest } from "../../open-sse/translator/index.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

describe("GitHub Copilot dotted Claude 5.5 thinking rules", () => {
  function claudeToGithubMessages(model, body) {
    const openai = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      model,
      structuredClone(body),
      body.stream ?? true,
      null,
      "github",
    );
    openai.model = model;
    return translateRequest(FORMATS.OPENAI, FORMATS.CLAUDE, model, openai, true, null, "github");
  }

  const classifierRequest = {
    max_tokens: 4096,
    stream: false,
    thinking: { type: "disabled" },
    system: [{ type: "text", text: "You are a security monitor." }],
    messages: [{ role: "user", content: "Evaluate the last action." }],
  };

  const mainLoopRequest = {
    max_tokens: 32000,
    stream: true,
    thinking: { type: "adaptive", display: "summarized" },
    output_config: { effort: "high" },
    tools: [
      {
        name: "Bash",
        description: "Run a command",
        input_schema: { type: "object", properties: { command: { type: "string" } } },
      },
    ],
    messages: [{ role: "user", content: "list files" }],
  };

  it.each([
    ["claude-opus-5.5", classifierRequest, undefined, { effort: "low" }],
    [
      "claude-opus-5.5",
      mainLoopRequest,
      { type: "adaptive", display: "summarized" },
      { effort: "high" },
    ],
    ["claude-sonnet-5.5", classifierRequest, { type: "between_tools" }, undefined],
    [
      "claude-sonnet-5.5",
      mainLoopRequest,
      { type: "adaptive", display: "summarized" },
      { effort: "high" },
    ],
    ["claude-opus-5", classifierRequest, { type: "disabled" }, undefined],
    [
      "claude-haiku-5.5",
      mainLoopRequest,
      { type: "adaptive", display: "summarized" },
      { effort: "high" },
    ],
    ["claude-haiku-5.5", classifierRequest, { type: "disabled" }, undefined],
  ])(
    "%s translates thinking and output_config for GitHub Copilot",
    (model, req, expectedThinking, expectedOutputConfig) => {
      const out = claudeToGithubMessages(model, req);
      expect(out.thinking).toEqual(expectedThinking);
      expect(out.output_config).toEqual(expectedOutputConfig);
    },
  );

  it("downgrades forced tool_choice on Opus 5.5 and keeps budget thinking on Haiku 4.5", () => {
    const opus = claudeToGithubMessages("claude-opus-5.5", {
      ...mainLoopRequest,
      tool_choice: { type: "any" },
    });
    expect(opus.tool_choice?.type).toBe("auto");

    const haiku45 = claudeToGithubMessages("claude-haiku-4.5", mainLoopRequest);
    expect(haiku45.thinking?.type).toBe("enabled");
    expect(haiku45.thinking?.budget_tokens).toBeGreaterThan(0);
  });

  it("preserves requested thinking display on always-on adaptive Claude models and omits switch without display", () => {
    const summarized = { mode: "level", level: "high", display: "summarized" };
    const anthropicOut = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.CLAUDE,
      "claude-opus-5-5",
      {
        model: "claude-opus-5-5",
        max_tokens: 4096,
        stream: true,
        thinking: { type: "adaptive", display: "summarized" },
        messages: [{ role: "user", content: "hi" }],
      },
      true,
      null,
      "claude",
    );
    expect(anthropicOut.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(anthropicOut.output_config).toEqual({ effort: "high" });

    const openaiOut = translateRequest(
      FORMATS.OPENAI,
      FORMATS.CLAUDE,
      "claude-opus-5-5",
      {
        model: "claude-opus-5-5",
        stream: true,
        reasoning_effort: "high",
        messages: [{ role: "user", content: "hi" }],
      },
      true,
      null,
      "claude",
    );
    expect(openaiOut.thinking).toEqual({ type: "adaptive", display: "summarized" });
    expect(openaiOut.output_config).toEqual({ effort: "high" });

    const fable = applyThinking(
      "claude",
      "claude-fable-5-2",
      { messages: [] },
      "claude",
      summarized,
    );
    expect(fable.thinking).toEqual({ type: "adaptive", display: "summarized" });

    const noDisplay = applyThinking("claude", "claude-opus-5-5", { messages: [] }, "claude", {
      mode: "level",
      level: "high",
    });
    expect(noDisplay.thinking).toBeUndefined();
    expect(noDisplay.output_config).toEqual({ effort: "high" });

    const nonClaude = applyThinking(
      "claude",
      "MiniMax-M3.1-Flash-Preview",
      { messages: [] },
      "minimax-code",
      summarized,
    );
    expect(nonClaude.thinking).toBeUndefined();
    expect(nonClaude.output_config).toEqual({ effort: "high" });
  });
});

describe("GLM 5.3 thinking cannot disable", () => {
  it.each([
    ["glm-5.3-flash", { reasoning_effort: "none" }],
    ["glm-5.3-flash", { reasoning_effort: "off" }],
    ["glm-5.3-flash", { thinking: { type: "disabled" } }],
    ["glm-5.3", { reasoning_effort: "none" }],
    ["glm-5.3", { thinking: { type: "enabled" } }],
  ])("%s never emits disabled thinking", (model, seed) => {
    const body = structuredClone(seed);
    applyThinking("claude", model, body, "glm");
    expect(body.enable_thinking).toBeUndefined();
    expect(body.thinking?.type).not.toBe("disabled");
  });

  it.each(["glm-5.1", "glm-5-turbo", "glm-5"])("%s still allows disabling thinking", (model) => {
    const body = { reasoning_effort: "none" };
    applyThinking("claude", model, body, "glm");
    expect(body.enable_thinking).toBe(false);
  });
});

describe("DeepSeek Claude tool filtering and thinking budgets", () => {
  const ALLOWED_TYPES = new Set(["web_search_20250305", "web_search_20260209"]);

  it("sends DeepSeek the client's own tools without a type and only the built-in tools it accepts", async () => {
    const toolArb = fc.oneof(
      fc.constant({ type: "custom", name: "Bash", input_schema: { type: "object" } }),
      fc.constant({ type: "future_tool_2099", name: "x" }),
      fc.constant({ type: "web_search_20250305", name: "web_search" }),
      fc.constant({ type: "web_search_20260209", name: "web_search" }),
    );
    await fc.assert(
      fc.property(fc.array(toolArb, { maxLength: 6 }), (tools) => {
        const out = prepareClaudeRequest(
          {
            model: "deepseek-v4-pro",
            max_tokens: 1024,
            messages: [{ role: "user", content: "hi" }],
            tools,
          },
          "deepseek",
        );
        const expected = tools.filter((t) => t.type === "custom" || ALLOWED_TYPES.has(t.type));
        if (expected.length === 0) {
          expect(out.tools).toBeUndefined();
        } else {
          expect(out.tools.map((t) => [t.name, t.type])).toEqual(
            expected.map((t) => [t.name, t.type === "custom" ? undefined : t.type]),
          );
        }
      }),
    );
    expect(
      prepareClaudeRequest(
        { model: "deepseek-v4-pro", max_tokens: 1024, messages: [{ role: "user", content: "hi" }] },
        "deepseek",
      ).tools,
    ).toBeUndefined();

    const nonWhitelisted = prepareClaudeRequest(
      {
        model: "glm-5.3",
        max_tokens: 1024,
        messages: [{ role: "user", content: "hi" }],
        tools: [
          { type: "custom", name: "Bash", input_schema: { type: "object" } },
          { type: "web_search_20250305", name: "web_search" },
          { name: "no_type_tool", input_schema: { type: "object" } },
        ],
      },
      "glm",
    );
    expect(nonWhitelisted.tools.map((t) => [t.name, t.type])).toEqual([
      ["Bash", undefined],
      ["no_type_tool", undefined],
    ]);
  });

  const customProvider = "openai-compatible-chat-budget-test";
  const dsModel = "deepseek-v4-flash";

  it.each([2048, 98304])(
    "preserves explicit budget_tokens=%s on a custom DeepSeek host",
    (budget) => {
      const body = { thinking: { type: "enabled", budget_tokens: budget }, max_tokens: 131072 };
      applyThinking(FORMATS.OPENAI, dsModel, body, customProvider);
      expect(body.thinking).toEqual({ type: "enabled", budget_tokens: budget });
      expect(body.max_tokens).toBe(131072);
    },
  );

  it("carries captured and translated thinking budgets on custom DeepSeek hosts without inventing one for effort-only", () => {
    const intent = captureThinking({ thinking: { type: "enabled", budget_tokens: 2048 } });
    const capturedBody = { max_tokens: 4096 };
    applyThinking(FORMATS.OPENAI, dsModel, capturedBody, customProvider, intent);
    expect(capturedBody.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });

    const translated = translateRequest(
      FORMATS.CLAUDE,
      FORMATS.OPENAI,
      dsModel,
      {
        messages: [{ role: "user", content: "Reply OK" }],
        max_tokens: 4096,
        thinking: { type: "enabled", budget_tokens: 2048 },
      },
      false,
      null,
      customProvider,
    );
    expect(translated.thinking).toEqual({ type: "enabled", budget_tokens: 2048 });

    const effortOnly = { reasoning_effort: "high" };
    applyThinking(FORMATS.OPENAI, dsModel, effortOnly, customProvider);
    expect(effortOnly).toEqual({ thinking: { type: "enabled" }, reasoning_effort: "high" });

    const disabled = { thinking: { type: "disabled", budget_tokens: 2048 } };
    applyThinking(FORMATS.OPENAI, dsModel, disabled, customProvider);
    expect(disabled).toEqual({ thinking: { type: "disabled" } });

    const responses = { thinking: { type: "enabled", budget_tokens: 2048 } };
    applyThinking(FORMATS.OPENAI_RESPONSES, "deepseek-v4.1-flash", responses, "opencode-go");
    expect(responses.thinking).toBeUndefined();
    expect(responses.reasoning).toEqual({ effort: "low", summary: "auto" });
  });

  it.each(["deepseek", "together", "opencode-go", "xiaomi-mimo"])(
    "keeps registered provider %s on the legacy enabled marker",
    (provider) => {
      const body = { thinking: { type: "enabled", budget_tokens: 2048 } };
      applyThinking(FORMATS.OPENAI, dsModel, body, provider);
      expect(body.thinking).toEqual({ type: "enabled" });
    },
  );
});
