import { describe, expect, it } from "vite-plus/test";
import {
  capabilitiesFromServiceKind,
  getCapabilitiesForModel,
  setCatalogSource,
} from "../../open-sse/providers/capabilities.js";
import { build } from "../../src/lib/modelCatalog/sync.js";

const CLAUDE_1M_ADAPTIVE = {
  contextWindow: 1000000,
  maxOutput: 128000,
  thinkingFormat: "claude-adaptive",
  reasoning: true,
  vision: true,
  search: true,
};

const API_WINDOW = 1050000;
const LEGACY_GPT5_WINDOW = 400000;

describe("capabilitiesFromServiceKind", () => {
  it.each([
    ["imageToText", "vision"],
    ["image", "imageOutput"],
    ["stt", "audioInput"],
    ["tts", "audioOutput"],
  ])("maps %s to %s capability", (kind, flag) => {
    expect(capabilitiesFromServiceKind(kind)).toMatchObject({ [flag]: true });
  });
});

describe("getCapabilitiesForModel — Claude families", () => {
  it.each([
    ["cc", "claude-opus-5"],
    ["cc", "claude-opus-5-thinking"],
    ["cc", "claude-opus-5-agentic"],
    ["cc", "claude-opus-5-thinking-agentic"],
    ["cc", "claude-opus-4-8"],
    ["cc", "claude-opus-4.8"],
    ["cc", "claude-opus-4-7"],
    ["cc", "claude-opus-4.7"],
    ["cc", "claude-opus-4-6"],
    ["kiro", "claude-opus-5"],
    ["kiro", "anthropic/claude-opus-5"],
    ["kiro", "claude-opus-5-thinking-agentic"],
    ["kiro", "claude-sonnet-5"],
    ["kiro", "anthropic/claude-sonnet-5"],
    ["kiro", "claude-sonnet-5-thinking-agentic"],
    ["claude", "claude-sonnet-5-5"],
    ["claude", "claude-sonnet-5.5"],
    ["claude", "anthropic/claude-sonnet-5-5"],
  ])("resolves %s/%s to 1M adaptive thinking", (provider, model) => {
    expect(getCapabilitiesForModel(provider, model)).toMatchObject(CLAUDE_1M_ADAPTIVE);
  });

  it("keeps Claude Opus 4.8 variants at 1M context and Opus 4.5 at 200k", () => {
    for (const model of [
      "claude-opus-4.8",
      "anthropic/claude-opus-4.8",
      "claude-opus-4-8",
      "claude-opus-4.8-thinking",
      "claude-opus-4-8-thinking",
    ]) {
      expect(getCapabilitiesForModel("kiro", model).contextWindow).toBe(1000000);
    }
    expect(getCapabilitiesForModel("cc", "claude-opus-4-5-20251101").contextWindow).toBe(200000);
  });

  it("reports Claude Fable 5.2 as permanent adaptive thinking", () => {
    expect(getCapabilitiesForModel("claude", "claude-fable-5-2")).toMatchObject({
      ...CLAUDE_1M_ADAPTIVE,
      thinkingCanDisable: false,
    });
  });

  it("gives Claude Haiku 5.5 adaptive thinking and 1M/128k limits while keeping 4.5 on budget", () => {
    expect(getCapabilitiesForModel("opencode-go", "claude-haiku-5-5")).toMatchObject({
      thinkingFormat: "claude-adaptive",
      reasoning: true,
      vision: true,
      contextWindow: 1000000,
      maxOutput: 128000,
    });
    expect(getCapabilitiesForModel(undefined, "claude-haiku-5-5").thinkingFormat).toBe(
      "claude-adaptive",
    );
    expect(getCapabilitiesForModel("claude", "claude-haiku-5-5").thinkingFormat).toBe(
      "claude-adaptive",
    );
    expect(getCapabilitiesForModel("opencode-go", "claude-haiku-4-5-20251001").thinkingFormat).toBe(
      "claude-budget",
    );
    expect(getCapabilitiesForModel("commandcode", "claude-haiku-5-5")).toMatchObject({
      contextWindow: 1000000,
      maxOutput: 128000,
      thinkingFormat: "commandcode",
      vision: true,
    });
  });
});

describe("getCapabilitiesForModel — model families", () => {
  it("reports Kiro GPT 5.6 variants and Codex GPT-6 Astra with 272k OpenAI thinking", () => {
    const expected = {
      contextWindow: 272000,
      maxOutput: 128000,
      thinkingFormat: "openai",
      reasoning: true,
      vision: true,
      search: true,
    };
    for (const [provider, model] of [
      ["kiro", "gpt-5.6-sol"],
      ["kiro", "openai/gpt-5.6-sol"],
      ["kiro", "gpt-5.6-terra-thinking"],
      ["kiro", "gpt-5.6-luna-agentic"],
      ["kiro", "gpt-5.6-sol-thinking-agentic"],
      ["codex", "gpt-6-astra"],
    ]) {
      expect(getCapabilitiesForModel(provider, model)).toMatchObject(expected);
    }
  });

  it("splits GPT-6 and GPT-5.4+ 1.05M API windows from lower gateway and legacy tiers", () => {
    for (const [provider, model] of [
      ["github", "gpt-6-luna"],
      ["azure", "gpt-6-luna"],
      ["openai", "gpt-6-luna"],
      ["github", "gpt-6-sol"],
      ["openai", "gpt-6-astra"],
    ]) {
      expect(getCapabilitiesForModel(provider, model).contextWindow, `${provider}/${model}`).toBe(
        API_WINDOW,
      );
    }

    expect(getCapabilitiesForModel("kiro", "gpt-5.6-luna").contextWindow).toBe(272000);
    expect(getCapabilitiesForModel("kiro", "gpt-5.6-luna-thinking-agentic").contextWindow).toBe(
      272000,
    );
    expect(getCapabilitiesForModel("codex", "gpt-5.6-luna").contextWindow).toBe(272000);
    expect(getCapabilitiesForModel("codex", "gpt-5.6-sol").contextWindow).toBe(372000);

    for (const model of [
      "gpt-5.4-high",
      "gpt-5.4-medium",
      "gpt-5.4-low",
      "gpt-5.5-xhigh",
      "gpt-5.5-high",
      "gpt-5.5-medium",
      "gpt-5.5-low",
    ]) {
      expect(getCapabilitiesForModel("devin-cli", model), model).toMatchObject({
        contextWindow: 200000,
        maxOutput: 128000,
        vision: true,
        reasoning: true,
        thinkingFormat: "openai",
      });
    }
    expect(getCapabilitiesForModel("dv", "gpt-5.5-high").contextWindow).toBe(200000);
    expect(getCapabilitiesForModel("devin", "gpt-5.5-high").contextWindow).toBe(200000);

    for (const model of [
      "gpt-5.4",
      "gpt-5.4-pro",
      "gpt-5.5",
      "gpt-5.5-pro",
      "gpt-5.6",
      "gpt-5.6-luna",
      "gpt-5.6-terra",
    ]) {
      expect(getCapabilitiesForModel("openai", model).contextWindow, model).toBe(API_WINDOW);
    }
    for (const model of [
      "gpt-5.4-mini",
      "gpt-5.4-nano",
      "gpt-5",
      "gpt-5.1",
      "gpt-5.2",
      "gpt-5.3-codex",
    ]) {
      expect(getCapabilitiesForModel("openai", model).contextWindow, model).toBe(
        LEGACY_GPT5_WINDOW,
      );
    }
  });

  it("records and applies models.dev Copilot limit deltas over local tables", () => {
    const upstream = {
      "github-copilot": {
        models: { "claude-sonnet-4.6": { limit: { context: 200000, output: 32000 } } },
      },
    };
    const entries = [
      {
        provider: "github",
        model: "claude-sonnet-4.6",
        current: { contextWindow: 200000, maxOutput: 64000 },
      },
    ];
    expect(build(upstream, entries).providers.github).toEqual({
      "claude-sonnet-4.6": { maxOutput: 32000 },
    });

    setCatalogSource({
      getModalities: () => null,
      getLimits: (provider, model) =>
        provider === "github" && model === "claude-sonnet-4.6" ? { maxOutput: 32000 } : null,
    });
    try {
      expect(getCapabilitiesForModel("github", "claude-sonnet-4.6").maxOutput).toBe(32000);
      expect(getCapabilitiesForModel("claude", "claude-sonnet-4.6").maxOutput).toBe(128000);
    } finally {
      setCatalogSource(null);
    }
  });

  it("distinguishes DeepSeek V4.1-Flash vision from text-only DeepSeek V4 models", () => {
    const v41 = {
      vision: true,
      reasoning: true,
      thinkingFormat: "deepseek",
      contextWindow: 1000000,
      maxOutput: 384000,
    };
    for (const [provider, model] of [
      [undefined, "deepseek-v4.1-flash"],
      ["opencode-go", "deepseek-v4.1-flash"],
      ["openrouter", "deepseek/deepseek-v4.1-flash"],
    ]) {
      expect(getCapabilitiesForModel(provider, model)).toMatchObject(v41);
    }
    expect(getCapabilitiesForModel("opencode-go", "deepseek-flash")).toMatchObject({
      vision: true,
      reasoning: true,
      thinkingFormat: "deepseek",
      contextWindow: 128000,
      maxOutput: 64000,
    });
    for (const model of ["deepseek-v4-pro", "deepseek-v4-flash", "deepseek/deepseek-v4-pro"]) {
      expect(getCapabilitiesForModel(null, model)).toMatchObject({
        vision: false,
        reasoning: true,
        thinkingFormat: "deepseek",
      });
    }
  });

  it("reports MiMo, Qwen, MiniMax, Gemini 3.7/3.8, and Airforce free models", () => {
    for (const model of ["mimo-v2.5", "mimo-v2.5-pro", "xiaomi/mimo-v2.5-pro", "mimo"]) {
      expect(getCapabilitiesForModel(null, model)).toMatchObject({
        vision: true,
        reasoning: true,
        thinkingCanDisable: false,
      });
    }
    expect(getCapabilitiesForModel(null, "mimo-omni-x")).toMatchObject({
      vision: true,
      audioInput: true,
      reasoning: true,
      thinkingCanDisable: false,
    });
    expect(getCapabilitiesForModel("unknown-provider", "mimo-v2.5")).toMatchObject({
      vision: true,
      thinkingFormat: "deepseek",
    });

    for (const model of ["qwen3.7-max", "Qwen3.6-Max-Preview", "qwen3.7-plus", "qwen3.7"]) {
      expect(getCapabilitiesForModel(null, model).vision).toBe(true);
    }
    expect(getCapabilitiesForModel(null, "qwq-32b")).toMatchObject({
      vision: false,
      reasoning: true,
      thinkingCanDisable: false,
    });

    for (const model of ["minimax-m2.7", "minimax-m2.5", "MiniMaxAI/MiniMax-M2.7", "minimax-m3"]) {
      expect(getCapabilitiesForModel(null, model).vision).toBe(true);
    }

    for (const model of ["gemini-3.7-flash-high", "gemini-3.8-flash-high"]) {
      expect(getCapabilitiesForModel("antigravity", model)).toMatchObject({
        vision: true,
        reasoning: true,
        thinkingFormat: "gemini-level",
        contextWindow: 1048576,
        maxOutput: 65536,
      });
    }

    expect(getCapabilitiesForModel("api-airforce", "kimi-k2.7-code").reasoning).toBe(true);
    expect(getCapabilitiesForModel("api-airforce", "gpt-oss-120b").reasoning).toBe(true);
  });

  it("splits GLM 5.2/5.3 1M windows from pre-5.2 200k windows without reasoning_effort", () => {
    for (const provider of ["zai", "glm-cn"]) {
      for (const model of [
        "glm-5.3",
        "glm-5.3-flash",
        "glm-5.3-highspeed",
        "glm-5.3-prime",
        "glm-5.2",
      ]) {
        expect(getCapabilitiesForModel(provider, model).contextWindow).toBe(1000000);
      }
    }
    for (const model of ["glm-5.1", "glm-5-turbo", "glm-5v-turbo", "glm-5", "glm-5.0"]) {
      const caps = getCapabilitiesForModel("zai", model);
      expect(caps.contextWindow).toBe(200000);
      expect(caps.thinkingEffortSupported).toBeFalsy();
    }
  });

  it("applies provider overrides for commandcode, codebuddy-cn, and opencode free models", () => {
    expect(getCapabilitiesForModel("commandcode", "deepseek/deepseek-v4.1-flash")).toMatchObject({
      vision: true,
      reasoning: true,
      thinkingFormat: "commandcode",
      thinkingEffortSupported: true,
      contextWindow: 1000000,
      maxOutput: 384000,
    });
    expect(getCapabilitiesForModel("commandcode", "MiniMaxAI/MiniMax-M3").vision).toBe(true);
    expect(getCapabilitiesForModel("commandcode", "deepseek/deepseek-v4-flash")).toMatchObject({
      vision: false,
      reasoning: true,
      thinkingFormat: "commandcode",
      thinkingEffortSupported: true,
    });

    expect(getCapabilitiesForModel("codebuddy-cn", "deepseek-v4-pro")).toMatchObject({
      vision: true,
      reasoning: true,
      thinkingFormat: "openai",
      thinkingCanDisable: true,
    });
    expect(getCapabilitiesForModel("codebuddy-cn", "minimax-m3")).toMatchObject({
      vision: true,
      thinkingFormat: "openai",
      thinkingCanDisable: false,
    });

    expect(getCapabilitiesForModel(undefined, "space-bunny-free")).toMatchObject({
      reasoning: true,
      thinkingFormat: "openai",
      contextWindow: 1048576,
      maxOutput: 524288,
    });
    expect(getCapabilitiesForModel("opencode-go", "space-bunny")).toMatchObject({
      reasoning: true,
      contextWindow: 1048576,
      maxOutput: 524288,
    });
    const freeFlash = getCapabilitiesForModel("opencode", "deepseek-v4.1-flash-free");
    expect(freeFlash.contextWindow).toBeLessThanOrEqual(330000);
    expect(freeFlash.maxOutput).toBeLessThanOrEqual(freeFlash.contextWindow);
    expect(freeFlash).toMatchObject({ vision: true, reasoning: true });

    expect(getCapabilitiesForModel(undefined, "big-pickle")).toMatchObject({
      reasoning: true,
      vision: false,
      contextWindow: 200000,
      maxOutput: 32000,
    });
    expect(getCapabilitiesForModel(undefined, "ring-2.6-1t-free")).toMatchObject({
      reasoning: true,
      vision: false,
      contextWindow: 262000,
      maxOutput: 66000,
    });
    expect(getCapabilitiesForModel(undefined, "exo-free")).toMatchObject({
      reasoning: true,
      vision: true,
      contextWindow: 1048576,
      maxOutput: 131072,
    });
  });
});
