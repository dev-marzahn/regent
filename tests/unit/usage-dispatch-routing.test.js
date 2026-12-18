import { describe, it, expect, vi, beforeEach } from "vite-plus/test";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(async () => ({
    ok: true,
    status: 200,
    json: async () => ({}),
    text: async () => "{}",
  })),
}));

const FIXED_USAGE_PAYLOAD = { plan: "pro", quotas: { daily: 100 } };

const mcode = vi.hoisted(() => ({
  getMiniMaxCodeUsage: vi.fn(async () => ({ plan: "pro", quotas: { daily: 100 } })),
}));
vi.mock("../../open-sse/services/minimaxCodeUsage.js", () => mcode);

import { getUsageForProvider } from "../../open-sse/services/usage.js";

const SUPPORTED = [
  "github",
  "gemini-cli",
  "google-ai-plan",
  "antigravity",
  "claude",
  "codex",
  "kiro",
  "qoder",
  "qoder-cn",
  "iflow",
  "ollama",
  "glm",
  "glm-cn",
  "minimax",
  "minimax-cn",
  "minimax-code",
  "minimax-code-global",
  "vercel-ai-gateway",
  "grok-cli",
  "kimi",
  "deepseek",
  "opencode-go",
  "zed",
  "commandcode",
  "synthetic",
];

describe("usage dispatch", { timeout: 20_000 }, () => {
  beforeEach(() => vi.clearAllMocks());

  it("returns a not-implemented message for unsupported providers", async () => {
    const res = await getUsageForProvider({ provider: "totally-unknown" });
    expect(res).toEqual({ message: "Usage API not implemented for totally-unknown" });
  });

  it("routes every supported provider to its handler", async () => {
    for (const provider of SUPPORTED) {
      const res = await getUsageForProvider({ provider, accessToken: "t", apiKey: "k" });
      expect(res, `${provider} routed`).toBeTypeOf("object");
      expect(res?.message).not.toBe(`Usage API not implemented for ${provider}`);
    }
  });

  it("forwards authType through to the handler and returns its usage payload", async () => {
    const res = await getUsageForProvider({ provider: "minimax-code", authType: "mcode-lease" });
    expect(res).toEqual(FIXED_USAGE_PAYLOAD);
    expect(mcode.getMiniMaxCodeUsage).toHaveBeenCalledWith(
      expect.objectContaining({ authType: "mcode-lease" }),
    );
  });
});
