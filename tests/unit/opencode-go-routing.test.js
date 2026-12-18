import { describe, expect, it } from "vite-plus/test";
import {
  PROVIDER_MODELS,
  getModelSupportedFormats,
  getModelTargetFormat,
} from "../../open-sse/config/providerModels.js";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { resolveTransport } from "../../open-sse/services/provider.js";

const CHAT_ONLY = [
  "glm-5.3",
  "glm-5.2",
  "glm-5.1",
  "glm-5",
  "kimi-k2.7-code",
  "kimi-k2.6",
  "kimi-k2.5",
  "kimi-k3",
  "kimi-k3.1-pro",
  "deepseek-flash",
  "longcat-2.0",
  "mimo-v2.6-flash",
  "mimo-v2.6-pro",
  "mimo-v2.5",
  "mimo-v2.5-pro",
  "mimo-v2-pro",
  "mimo-v2-omni",
  "hy4-preview",
  "hy3",
  "hy3-preview",
  "omen-alpha",
];
const CLAUDE_CAPABLE = [
  "minimax-m3",
  "minimax-m2.7",
  "minimax-m2.5",
  "space-bunny-free",
  "qwen3.8-max",
  "qwen3.8-flash",
  "qwen3.7-max",
  "qwen3.7-plus",
  "qwen3.6-plus",
  "qwen3.5-plus",
];
const RESPONSES_CAPABLE = ["deepseek-v4-pro", "deepseek-v4-flash", "deepseek-v4.1-flash"];
const RESPONSES_ONLY = [
  "muse-spark-1.2-contributor",
  "muse-spark-1.3-contributor",
  "grok-4.7",
  "grok-4.6",
  "grok-4.5",
  "gpt-5.6-luna",
  "gpt-6-luna",
];
const CLAUDE_ONLY = ["claude-haiku-5-5"];

describe("OpenCode Go model catalog and format routing", () => {
  it("lists all documented OpenCode Go models", () => {
    const ids = (PROVIDER_MODELS["opencode-go"] || []).map((m) => m.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "glm-5.3-flash",
        "deepseek-v4-flash-vision-exp",
        ...CHAT_ONLY,
        ...CLAUDE_CAPABLE,
        ...RESPONSES_CAPABLE,
        ...RESPONSES_ONLY,
        ...CLAUDE_ONLY,
      ]),
    );
  });

  it("declares supportedFormats per model family and preserves thinking-suffix lookups", () => {
    for (const m of CHAT_ONLY)
      expect(getModelSupportedFormats("opencode-go", m)).toEqual(["openai"]);
    for (const m of CLAUDE_CAPABLE)
      expect(getModelSupportedFormats("opencode-go", m)).toEqual(["openai", "claude"]);
    for (const m of RESPONSES_CAPABLE) {
      expect(getModelSupportedFormats("opencode-go", m)).toEqual([
        "openai",
        "claude",
        "openai-responses",
      ]);
    }
    for (const m of RESPONSES_ONLY)
      expect(getModelSupportedFormats("opencode-go", m)).toEqual(["openai-responses"]);
    for (const m of CLAUDE_ONLY) {
      expect(getModelSupportedFormats("opencode-go", m)).toEqual(["claude"]);
      expect(getModelTargetFormat("opencode-go", m)).toBe("claude");
    }

    for (const m of ["gpt-5.6-luna(high)", "grok-4.6(high)"]) {
      expect(getModelSupportedFormats("opencode-go", m)).toEqual(["openai-responses"]);
      expect(getModelTargetFormat("opencode-go", m)).toBe("openai-responses");
    }
  });

  it("falls back by model family for unknown passthrough ids while curated entries win", () => {
    expect(getModelSupportedFormats("opencode-go", "grok-4.8")).toEqual(["openai-responses"]);
    expect(getModelTargetFormat("opencode-go", "gpt-6-foo")).toBe("openai-responses");
    for (const m of ["kimi-k4", "glm-6", "mimo-v3", "omen-beta"]) {
      expect(getModelSupportedFormats("opencode-go", m)).toEqual(["openai"]);
    }
    for (const m of ["minimax-m9", "qwen4-max"]) {
      expect(getModelSupportedFormats("opencode-go", m)).toEqual(["openai", "claude"]);
    }
    expect(getModelSupportedFormats("opencode-go", "deepseek-flash")).toEqual(["openai"]);
    expect(getModelSupportedFormats("opencode-go", "deepseek-v4-pro")).toEqual([
      "openai",
      "claude",
      "openai-responses",
    ]);
  });

  it("resolves openai, claude, and openai-responses transports with expected endpoints and auth", () => {
    expect((PROVIDERS["opencode-go"].transports || []).map((t) => t.format)).toEqual([
      "openai",
      "claude",
      "openai-responses",
    ]);
    const claude = resolveTransport("opencode-go", "claude");
    expect(claude.baseUrl).toBe("https://opencode.ai/inference/go/anthropic/v1/messages");
    expect(claude.auth.header).toBe("x-api-key");
    expect(claude.auth.anthropicVersion).toBe(true);
    expect(resolveTransport("opencode-go", "openai-responses").baseUrl).toBe(
      "https://opencode.ai/inference/go/openai/v1/responses",
    );
    expect(resolveTransport("opencode-go", "openai").baseUrl).toBe(
      "https://opencode.ai/inference/go/openai/v1/chat/completions",
    );
  });
});
