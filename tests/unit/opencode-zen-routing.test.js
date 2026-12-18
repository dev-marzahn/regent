import { describe, expect, it } from "vite-plus/test";
import { PROVIDER_MODELS, getModelSupportedFormats } from "../../open-sse/config/providerModels.js";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { resolveTransport } from "../../open-sse/services/provider.js";

const CHAT_ONLY = [
  "deepseek-v4-pro",
  "deepseek-v4-flash",
  "deepseek-v4-flash-vision-exp",
  "glm-5.3-flash",
  "glm-5.3",
  "glm-5.2",
  "glm-5.1",
  "glm-5",
  "minimax-m3",
  "minimax-m2.7",
  "minimax-m2.5",
  "kimi-k3",
  "kimi-k2.7-code",
  "kimi-k2.6",
  "kimi-k2.5",
  "big-pickle",
  "deepseek-v4-flash-free",
  "mimo-v2.6-flash-free",
  "mimo-v2.5-free",
  "ling-3.0-flash-fin-free",
  "nemotron-3-ultra-free",
  "nemotron-3.5-lightning-free",
];
const CLAUDE_CAPABLE = [
  "claude-fable-5",
  "claude-opus-5",
  "claude-opus-4-8",
  "claude-opus-4-7",
  "claude-opus-4-6",
  "claude-opus-4-5",
  "claude-sonnet-5",
  "claude-sonnet-4-6",
  "claude-sonnet-4-5",
  "claude-sonnet-4",
  "claude-haiku-4-5",
  "qwen3.6-plus",
  "qwen3.5-plus",
  "union-alpha",
];
const RESPONSES_CAPABLE = [
  "gpt-6-astra",
  "gpt-5.6-sol",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.5",
  "gpt-5.5-pro",
  "gpt-5.4",
  "gpt-5.4-pro",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5.3-codex-spark",
  "gpt-5.3-codex",
  "gpt-5.2",
  "gpt-5.2-codex",
  "gpt-5.1",
  "gpt-5.1-codex-max",
  "gpt-5.1-codex",
  "gpt-5.1-codex-mini",
  "gpt-5",
  "gpt-5-codex",
  "gpt-5-nano",
  "grok-build-0.1",
  "grok-4.6",
  "grok-4.5",
  "muse-spark-1.3",
  "muse-spark-1.2",
  "muse-spark-1.3-contributor-free",
  "muse-spark-1.2-contributor-free",
];

describe("OpenCode Zen model catalog and transport routing", () => {
  it("lists documented Zen models and declares supportedFormats per lane", () => {
    const ids = (PROVIDER_MODELS.ocz || []).map((m) => m.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "muse-spark-1.3-contributor-free",
        "gpt-5.5",
        "claude-opus-5",
        "kimi-k3",
        "deepseek-v4-pro",
      ]),
    );
    expect(ids.length).toBeGreaterThan(60);

    for (const m of CLAUDE_CAPABLE) expect(getModelSupportedFormats("ocz", m)).toEqual(["claude"]);
    for (const m of RESPONSES_CAPABLE)
      expect(getModelSupportedFormats("ocz", m)).toEqual(["openai-responses"]);
    for (const m of CHAT_ONLY) expect(getModelSupportedFormats("ocz", m)).toEqual(["openai"]);
  });

  it("resolves openai, claude, and openai-responses transports with expected endpoints and auth", () => {
    expect((PROVIDERS["opencode-zen"].transports || []).map((t) => t.format)).toEqual([
      "openai",
      "claude",
      "openai-responses",
    ]);
    const claude = resolveTransport("opencode-zen", "claude");
    expect(claude.baseUrl).toBe("https://opencode.ai/zen/v1/messages");
    expect(claude.auth.header).toBe("x-api-key");
    expect(claude.auth.anthropicVersion).toBe(true);
    expect(resolveTransport("opencode-zen", "openai-responses").baseUrl).toBe(
      "https://opencode.ai/zen/v1/responses",
    );
    expect(resolveTransport("opencode-zen", "openai").baseUrl).toBe(
      "https://opencode.ai/zen/v1/chat/completions",
    );
  });
});
