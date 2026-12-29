import { describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import {
  parseSuffix,
  extractThinking,
  applyThinking,
} from "../../open-sse/translator/concerns/thinkingUnified.js";
import { extractReasoningText } from "../../open-sse/translator/concerns/reasoning.js";

const apply = (targetFormat, model, body, provider) => {
  const copy = JSON.parse(JSON.stringify(body));
  applyThinking(targetFormat, model, copy, provider);
  return copy;
};

describe("parseSuffix and extractThinking", () => {
  it("parses level, numeric budget, auto, none and absent suffixes", async () => {
    await fc.assert(
      fc.property(fc.stringMatching(/^[a-z][a-z0-9.-]{1,18}$/), (model) => {
        for (const level of ["low", "medium", "high", "ultra"]) {
          expect(parseSuffix(`${model}(${level})`)).toEqual({
            cleanModel: model,
            override: { mode: "level", level },
          });
        }
        expect(parseSuffix(model)).toEqual({ cleanModel: model, override: null });
      }),
      { numRuns: 15 },
    );

    await fc.assert(
      fc.property(fc.integer({ min: 1024, max: 65536 }), (budget) => {
        expect(parseSuffix(`model(${budget})`)).toEqual({
          cleanModel: "model",
          override: { mode: "budget", budget },
        });
      }),
      { numRuns: 10 },
    );

    expect(parseSuffix("m(auto)").override).toEqual({ mode: "auto" });
    expect(parseSuffix("m(none)").override).toEqual({ mode: "none" });
  });

  it("extracts thinking intent across Claude, OpenAI, Responses, Gemini and Qwen shapes", () => {
    expect(extractThinking({ thinking: { type: "enabled", budget_tokens: 4096 } })).toEqual({
      mode: "budget",
      budget: 4096,
    });
    expect(extractThinking({ thinking: { type: "disabled" } })).toEqual({ mode: "none" });
    expect(extractThinking({ reasoning_effort: "high" })).toEqual({ mode: "level", level: "high" });
    expect(extractThinking({ reasoning: { effort: "none" } })).toEqual({ mode: "none" });
    expect(extractThinking({ thinkingConfig: { thinkingBudget: 0 } })).toEqual({ mode: "none" });
    expect(extractThinking({ enable_thinking: false })).toEqual({ mode: "none" });
    expect(extractThinking({ messages: [] })).toBeNull();
    expect(extractThinking({ thinking: { type: "enabled" }, reasoning_effort: "high" })).toEqual({
      mode: "level",
      level: "high",
    });
    expect(
      extractThinking({ thinking: { type: "enabled" }, reasoning: { effort: "medium" } }),
    ).toEqual({ mode: "level", level: "medium" });
  });

  it("extracts reasoning text from reasoning_content, reasoning and reasoning_details arrays", () => {
    expect(extractReasoningText({ reasoning_content: "abc" })).toBe("abc");
    expect(extractReasoningText({ reasoning: "xyz" })).toBe("xyz");
    expect(
      extractReasoningText({ reasoning_details: [{ text: "a" }, { content: "b" }, "c"] }),
    ).toBe("abc");
    expect(extractReasoningText({ content: "hello" })).toBe("");
  });
});

describe("applyThinking per provider and wire format", () => {
  it("applies Claude adaptive, permanently adaptive, budget and display rules", () => {
    const opus = apply("claude", "claude-opus-4.7", { reasoning_effort: "high" }, "claude");
    expect(opus.output_config).toEqual({ effort: "high" });
    expect(opus.thinking).toEqual({ type: "adaptive" });

    const opusAuto = apply(
      "claude",
      "claude-opus-4.7",
      { thinking: { type: "adaptive" } },
      "claude",
    );
    expect(opusAuto.output_config).toEqual({ effort: "high" });
    expect(opusAuto.thinking).toEqual({ type: "adaptive" });

    const fableAuto = apply(
      "claude",
      "claude-fable-5-2",
      { thinking: { type: "adaptive" } },
      "claude",
    );
    expect(fableAuto.output_config).toEqual({ effort: "high" });
    expect(fableAuto.thinking).toBeUndefined();

    const fableEffort = apply("claude", "claude-fable-5-2", { reasoning_effort: "high" }, "claude");
    expect(fableEffort.output_config).toEqual({ effort: "high" });
    expect(fableEffort.thinking).toBeUndefined();

    const haiku = apply("claude", "claude-haiku-4.5", { reasoning_effort: "high" }, "claude");
    expect(haiku.thinking).toEqual({ type: "enabled", budget_tokens: 24576 });

    const withDisplay = apply(
      "claude",
      "claude-sonnet-5",
      {
        thinking: { type: "adaptive", display: "summarized" },
        output_config: { effort: "high" },
        messages: [],
      },
      "claude",
    );
    expect(withDisplay.thinking).toEqual({ type: "adaptive", display: "summarized" });

    const budgetDisplay = apply(
      "claude",
      "claude-haiku-4-5-20251001",
      {
        thinking: { type: "adaptive", display: "omitted" },
        output_config: { effort: "low" },
        messages: [],
      },
      "claude",
    );
    expect(budgetDisplay.thinking.type).toBe("enabled");
    expect(budgetDisplay.thinking.display).toBe("omitted");

    const withoutDisplay = apply(
      "claude",
      "claude-sonnet-5",
      { thinking: { type: "adaptive" }, output_config: { effort: "high" }, messages: [] },
      "claude",
    );
    expect(withoutDisplay.thinking).toEqual({ type: "adaptive" });

    const minimax = apply("claude", "MiniMax-M3", { reasoning_effort: "high" }, "minimax");
    expect(minimax.thinking).toEqual({ type: "adaptive" });
  });

  it("applies Gemini 3 thinkingLevel, clamping, output floor and Gemini 2.5 thinkingBudget", () => {
    expect(
      apply("gemini", "gemini-3-pro", { reasoning_effort: "medium" }, "gemini").generationConfig
        .thinkingConfig.thinkingLevel,
    ).toBe("medium");

    for (const effort of ["max", "xhigh", "auto"]) {
      const out = apply("gemini", "gemini-3-pro", { reasoning_effort: effort }, "gemini");
      expect(out.generationConfig.thinkingConfig.thinkingLevel).toBe("high");
    }

    const g3Cli = apply(
      "gemini-cli",
      "gemini-3.1-pro-preview",
      { request: { generationConfig: { maxOutputTokens: 128 } }, reasoning_effort: "high" },
      "gemini-cli",
    );
    expect(g3Cli.request.generationConfig.thinkingConfig).toEqual({
      thinkingLevel: "high",
      includeThoughts: true,
    });
    expect(g3Cli.request.generationConfig.maxOutputTokens).toBe(65535);

    const g25 = apply("gemini", "gemini-2.5-flash", { reasoning_effort: "high" }, "gemini");
    expect(g25.generationConfig.thinkingConfig.thinkingBudget).toBe(24576);
    expect(g25.generationConfig.thinkingConfig.thinkingLevel).toBeUndefined();

    const g25Cli = apply(
      "gemini-cli",
      "gemini-2.5-pro",
      { request: { generationConfig: { maxOutputTokens: 1024 } }, reasoning_effort: "high" },
      "gemini-cli",
    );
    expect(g25Cli.request.generationConfig.thinkingConfig).toEqual({
      thinkingBudget: 24576,
      includeThoughts: true,
    });
    expect(g25Cli.request.generationConfig.maxOutputTokens).toBe(32768);

    const nativeG3 = apply(
      "gemini-cli",
      "gemini-3.5-flash-lite",
      { reasoning_effort: "medium" },
      "gemini-cli",
    );
    expect(nativeG3.generationConfig.thinkingConfig.thinkingLevel).toBe("medium");
  });

  it("applies GLM, Qwen, DeepSeek, Kimi, OpenAI, Codex and aggregator rules", () => {
    const glmOff = apply("openai", "glm-4.6", { reasoning_effort: "none" }, "glm");
    expect(glmOff.enable_thinking).toBe(false);
    expect(glmOff.thinking).toBeUndefined();

    for (const [input, expected] of [
      ["high", "high"],
      ["max", "max"],
      ["xhigh", "max"],
      ["low", "low"],
      ["medium", "high"],
      ["minimal", "low"],
    ]) {
      const out = apply("openai", "glm-5.3", { reasoning_effort: input }, "glm-cn");
      expect(out.thinking).toEqual({ type: "enabled" });
      expect(out.reasoning_effort).toBe(expected);
    }

    expect(apply("openai", "glm-5.2", { reasoning_effort: "low" }, "glm-cn").reasoning_effort).toBe(
      "low",
    );
    const glm47 = apply("openai", "glm-4.7", { reasoning_effort: "low" }, "glm-cn");
    expect(glm47.thinking).toEqual({ type: "enabled" });
    expect(glm47.reasoning_effort).toBeUndefined();

    const qwen = apply("openai", "qwen3-max", { reasoning_effort: "medium" }, "qwen");
    expect(qwen.enable_thinking).toBe(true);
    expect(qwen.thinking_budget).toBe(8192);
    expect(apply("openai", "qwq-32b", { reasoning_effort: "none" }, "qwen").enable_thinking).toBe(
      true,
    );

    const ds = apply("openai", "deepseek-v4-pro", { reasoning_effort: "low" }, "deepseek");
    expect(ds.thinking).toEqual({ type: "enabled" });
    expect(ds.reasoning_effort).toBe("high");

    expect(
      apply("openai", "kimi-k2.6", { reasoning_effort: "high" }, "kimi").reasoning_effort,
    ).toBe("high");
    expect(
      apply("openai", "kimi-k2.7", { reasoning_effort: "auto" }, "kimchi").reasoning_effort,
    ).toBe("high");
    expect(
      apply("openai", "kimi-k2.7", { reasoning_effort: "minimal" }, "kimchi").reasoning_effort,
    ).toBe("low");
    expect(
      apply("openai", "kimi-k2.7", { reasoning_effort: "xhigh" }, "kimchi").reasoning_effort,
    ).toBe("max");

    expect(
      apply("openai", "gpt-4o", { reasoning_effort: "high" }, "openai").reasoning_effort,
    ).toBeUndefined();

    const sfGlm = apply("openai", "zai-org/GLM-5", { reasoning_effort: "high" }, "siliconflow");
    expect(sfGlm.reasoning_effort).toBe("high");
    expect(sfGlm.enable_thinking).toBeUndefined();

    expect(
      apply("openai", "gpt-5(low)", { reasoning_effort: "high" }, "openai").reasoning_effort,
    ).toBe("low");
    expect(
      apply("openai", "gpt-5.3-codex", { reasoning_effort: "xhigh" }, "codex").reasoning_effort,
    ).toBe("xhigh");

    for (const [model, effort, expected] of [
      ["gpt-5.6-sol", "max", "max"],
      ["gpt-5.6-sol", "ultra", "ultra"],
      ["gpt-5.6-terra", "max", "max"],
      ["gpt-5.6-terra", "ultra", "ultra"],
      ["gpt-5.6-luna", "max", "max"],
      ["gpt-5.6-luna", "ultra", "max"],
    ]) {
      const out = apply("openai-responses", model, { reasoning: { effort } }, "codex");
      expect(out.reasoning?.effort).toBe(expected);
    }

    expect(apply("openai-responses", "gpt-5.6-sol(ultra)", {}, "codex").reasoning?.effort).toBe(
      "ultra",
    );
    expect(
      apply("openai", "gpt-5.6-sol", { reasoning_effort: "max" }, "kiro").reasoning_effort,
    ).toBe("xhigh");
  });

  it("uses wire thinking shape on custom compatible nodes, CommandCode, OpenCode Free and Responses transports", () => {
    const OPENAI_NODE = "openai-compatible-chat-mac-studio";
    const ANTHROPIC_NODE = "anthropic-compatible-relay";
    const QWEN = "qwen3.8-27b-heretic-abliterated-uncensored";

    for (const model of [
      "gemini-3.5-flash-lite",
      "gemini-3.7-flash",
      "gemini-3-pro",
      "gemini-2.5-flash",
    ]) {
      const out = apply("openai", model, { reasoning_effort: "medium" }, "my-custom-gemini-openai");
      expect(out.reasoning_effort).toBe("medium");
      expect(out.generationConfig).toBeUndefined();
      expect(out.thinkingConfig).toBeUndefined();
    }

    for (const [model, effort] of [
      [QWEN, "none"],
      [QWEN, "low"],
      ["glm-5.2", "high"],
      ["glm-4.7", "none"],
      ["kimi-k2.5-instruct", "medium"],
      ["minimax-m3", "low"],
      ["hunyuan-t2", "high"],
    ]) {
      const out = apply("openai", model, { reasoning_effort: effort }, OPENAI_NODE);
      expect(out).toEqual({ reasoning_effort: effort });
    }

    expect(
      apply(
        "openai-responses",
        QWEN,
        { reasoning: { effort: "none" } },
        "openai-compatible-responses-x",
      ).enable_thinking,
    ).toBeUndefined();

    expect(apply("claude", QWEN, { thinking: { type: "disabled" } }, ANTHROPIC_NODE)).toEqual({
      thinking: { type: "disabled" },
    });
    expect(
      apply("claude", QWEN, { thinking: { type: "enabled", budget_tokens: 4096 } }, ANTHROPIC_NODE),
    ).toEqual({ thinking: { type: "enabled", budget_tokens: 4096 } });
    expect(
      apply("claude", "MiniMax-M2", { thinking: { type: "disabled" } }, ANTHROPIC_NODE),
    ).toEqual({ thinking: { type: "enabled", budget_tokens: 1024 } });

    const anthropicClaude = apply(
      "claude",
      "claude-opus-4.7",
      { reasoning_effort: "high" },
      ANTHROPIC_NODE,
    );
    expect(anthropicClaude.output_config).toEqual({ effort: "high" });
    expect(anthropicClaude.thinking).toEqual({ type: "adaptive" });

    const dashscopeQwen = apply("openai", QWEN, { reasoning_effort: "none" }, "alims-intl");
    expect(dashscopeQwen.enable_thinking).toBe(false);
    expect(dashscopeQwen.reasoning_effort).toBeUndefined();

    for (const effort of ["low", "high", "max"]) {
      const out = apply(
        "commandcode",
        "deepseek/deepseek-v4.1-flash",
        {
          params: { model: "deepseek/deepseek-v4.1-flash", messages: [] },
          reasoning_effort: effort,
        },
        "commandcode",
      );
      expect(out.params.reasoning_effort).toBe(effort);
      expect(out.reasoning_effort).toBeUndefined();
      expect(out.thinking).toBeUndefined();
    }

    for (const level of ["low", "medium", "high", "xhigh", "none"]) {
      const body = {
        model: "oc/space-bunny-free",
        messages: [{ role: "user", content: "hi" }],
        reasoning_effort: level,
      };
      expect(apply("openai", "oc/space-bunny-free", body, "oc").reasoning_effort).toBe(level);
      const resp = apply("openai-responses", "oc/space-bunny-free", body, "oc");
      if (level === "none") expect(resp.reasoning).toBeUndefined();
      else expect(resp.reasoning?.effort).toBe(level);
    }

    const bunnyMax = {
      model: "oc/space-bunny-free",
      messages: [{ role: "user", content: "hi" }],
      reasoning_effort: "max",
    };
    expect(apply("openai", "oc/space-bunny-free", bunnyMax, "oc").reasoning_effort).toBe("xhigh");
    expect(apply("openai-responses", "oc/space-bunny-free", bunnyMax, "oc").reasoning?.effort).toBe(
      "xhigh",
    );
    expect(
      apply("openai", "oc/no-such-model-xyz", { ...bunnyMax, reasoning_effort: "high" }, "oc")
        .reasoning_effort,
    ).toBeUndefined();

    const ocResp = apply(
      "openai-responses",
      "deepseek-v4.1-flash",
      { input: [{ role: "user", content: "hi" }], reasoning: { effort: "high" } },
      "opencode-go",
    );
    expect(ocResp.reasoning).toEqual({ effort: "high", summary: "auto" });
    expect(ocResp.reasoning_effort).toBeUndefined();
    expect(ocResp.thinking).toBeUndefined();

    const ocChat = apply(
      "openai",
      "deepseek-v4.1-flash",
      { messages: [{ role: "user", content: "hi" }], reasoning_effort: "high" },
      "opencode-go",
    );
    expect(ocChat.thinking).toEqual({ type: "enabled" });
    expect(ocChat.reasoning_effort).toBe("high");
    expect(ocChat.reasoning).toBeUndefined();

    const ocNone = apply(
      "openai-responses",
      "deepseek-v4.1-flash",
      { input: [{ role: "user", content: "hi" }], reasoning: { effort: "none" } },
      "opencode-go",
    );
    expect(ocNone.reasoning).toBeUndefined();
    expect(ocNone.reasoning_effort).toBeUndefined();
    expect(ocNone.thinking).toBeUndefined();

    const museResp = apply(
      "openai-responses",
      "muse-spark-1.3",
      { input: [{ role: "user", content: "hi" }], reasoning: { effort: "high" } },
      "muse",
    );
    expect(museResp.reasoning).toEqual({ effort: "high", summary: "auto" });
    expect(museResp.reasoning_effort).toBeUndefined();

    const defaultResp = apply(
      "openai-responses",
      "oc/space-bunny-free",
      { messages: [{ role: "user", content: "hi" }], reasoning_effort: "high" },
      "oc",
    );
    expect(defaultResp.reasoning).toEqual({ effort: "high", summary: "auto" });
    expect(defaultResp.reasoning_effort).toBeUndefined();
  });
});
