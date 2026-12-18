import { describe, it, expect } from "vite-plus/test";
import {
  xxHash64,
  computeBuildHash,
  computeCch,
  isOfficialAnthropicBase,
  ensureBillingHeader,
  stripBillingHeader,
  signClaudeBody,
  findBillingText,
} from "../../open-sse/utils/claudeFingerprint.js";
import { detectClaudeCodeRequest } from "../../open-sse/utils/claudeCodeDetection.js";
import { selectClaudeBeta } from "../../open-sse/utils/claudeBeta.js";
import { applyClaudeRequestHeaders } from "../../open-sse/utils/claudeRequestHeaders.js";
import { isUnifiedRateLimitRejection, parseClaudeResetMs, classifyClaudeError } from "../../open-sse/utils/claudeErrors.js";
import { needsClaudeIdentity } from "../../open-sse/utils/claudeIdentity.js";
import { sanitizeClaudeRequestParams, finalizeClaudeRequest } from "../../open-sse/utils/claudeCloaking.js";

const CCH_SEED = 0x4d659218e32a3268n;

describe("claudeCloaking fingerprint and request shaping", () => {
  it.each([
    ["", 0xef46db3751d8e999n],
    ["a", 0xd24ec4f1a98c6e5bn],
    ["abc", 0x44bc2cf5ad770999n],
    ["Nobody inspects the spammish repetition", 0xfbcea83c8a378bf1n],
    ["a".repeat(33), 0x18f3ff0c21e3b24bn],
    ["a".repeat(128), 0x6550288941193272n],
  ])("xxHash64 matches the reference vector for %j", (input, expected) => {
    expect(xxHash64(Buffer.from(input))).toBe(expected);
  });

  it("xxHash64 matches the reference vector with the cch seed", () => {
    expect(xxHash64(Buffer.from("abc"), CCH_SEED)).toBe(0xdfc4f4d6913699b6n);
  });

  it("computes the cch over the body view with the model emptied", () => {
    expect(computeCch('{"model":"claude-opus-5-5","messages":[{"role":"user","content":"hi"}]}')).toBe("03074");
  });

  it("computes the build hash from the sampled characters of the first user message", () => {
    expect(computeBuildHash("hello world from user message", "2.1.337")).toBe("6a9");
  });

  it("identifies official Anthropic hosts and rejects third-party relays", () => {
    expect(isOfficialAnthropicBase("https://api.anthropic.com/v1/messages")).toBe(true);
    expect(isOfficialAnthropicBase("https://proxy.example.com/v1/messages")).toBe(false);
    expect(isOfficialAnthropicBase("not-a-url")).toBe(false);
  });

  it("adds, signs, and strips the billing header cleanly", () => {
    const base = {
      model: "claude-opus-5-5",
      system: "Be concise.",
      messages: [{ role: "user", content: "Explain how TLS handshakes work in detail" }],
    };
    const withBilling = ensureBillingHeader(base);
    expect(findBillingText(withBilling)).toMatch(/x-anthropic-billing-header:.*cch=00000;/);

    const signed = signClaudeBody(withBilling);
    expect(findBillingText(signed)).toMatch(/cch=[0-9a-f]{5};/);
    expect(findBillingText(signed)).not.toContain("cch=00000;");

    const stripped = stripBillingHeader(signed);
    expect(findBillingText(stripped)).toBeNull();
    expect(stripped.system).toEqual([{ type: "text", text: "Be concise." }]);
  });

  it("sanitizes incompatible sampling and forced tool_choice parameters", () => {
    const opusForced = sanitizeClaudeRequestParams(
      {
        model: "claude-opus-5-5",
        top_k: 40,
        top_p: 0.5,
        temperature: 0.7,
        thinking: { type: "enabled", budget_tokens: 2048 },
        tool_choice: { type: "tool", name: "lookup" },
      },
      "claude",
    );
    expect(opusForced.top_k).toBeUndefined();
    expect(opusForced.top_p).toBeUndefined();
    expect(opusForced.tool_choice).toEqual({ type: "auto" });

    const sonnetForced = sanitizeClaudeRequestParams(
      {
        model: "claude-sonnet-4-5",
        thinking: { type: "enabled", budget_tokens: 2048 },
        tool_choice: { type: "tool", name: "lookup" },
        output_config: { effort: "high" },
      },
      "claude",
    );
    expect(sonnetForced.thinking).toBeUndefined();
    expect(sonnetForced.output_config).toBeUndefined();
  });

  it("finalizes OAuth requests with identity and billing header, and strips billing for third-party relays", () => {
    const oauthCreds = {
      accessToken: "sk-ant-oat01-test-token",
      connectionId: "conn-1",
      providerSpecificData: { accountUuid: "11111111-1111-4111-8111-111111111111" },
    };
    expect(needsClaudeIdentity("claude", "claude", oauthCreds)).toBe(true);
    expect(needsClaudeIdentity("claude", "claude", { apiKey: "sk-ant-api03-key" })).toBe(false);
    expect(
      needsClaudeIdentity("anthropic-compatible-custom", "claude", {
        ...oauthCreds,
        providerSpecificData: { baseUrl: "https://relay.example.com/v1/messages" },
      }),
    ).toBe(false);

    const finalized = finalizeClaudeRequest(
      {
        model: "claude-opus-5-5",
        messages: [{ role: "user", content: "Hello Claude Code world!" }],
      },
      "claude",
      "claude",
      oauthCreds,
    );
    expect(findBillingText(finalized)).toMatch(/cch=[0-9a-f]{5};/);
    const parsedUserId = JSON.parse(finalized.metadata?.user_id || "{}");
    expect(parsedUserId).toMatchObject({
      device_id: expect.stringMatching(/^[0-9a-f]{64}$/),
      account_uuid: expect.stringMatching(/^[0-9a-f-]{36}$/),
      session_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
    });

    const thirdParty = finalizeClaudeRequest(
      finalized,
      "anthropic-compatible-custom",
      "claude",
      { providerSpecificData: { baseUrl: "https://relay.example.com/v1/messages" } },
    );
    expect(findBillingText(thirdParty)).toBeNull();
  });

  it("applies Claude request headers and selects model-appropriate beta flags", () => {
    const headers = {};
    const body = ensureBillingHeader({
      model: "claude-opus-5-5",
      speed: "fast",
      thinking: { type: "adaptive", display: "updates" },
      messages: [{ role: "user", content: "hi" }],
    });
    const rawHeaders = {
      "user-agent": "claude-cli/2.1.337 (external, cli)",
      "x-app": "cli",
      "anthropic-beta": "claude-code-20250219,custom-future-beta-2026-12-01",
      "x-client-request-id": "req-123",
    };
    applyClaudeRequestHeaders(headers, "claude", "claude-opus-5-5", body, {
      accessToken: "sk-ant-oat01-test",
      rawHeaders,
    });
    expect(headers["Accept"]).toBe("application/json");
    expect(headers["Accept-Encoding"]).toBe("gzip, deflate, br, zstd");
    expect(headers["Anthropic-Beta"]).toContain("oauth-2025-04-20");
    expect(headers["Anthropic-Beta"]).toContain("fast-mode-2026-02-01");
    expect(headers["Anthropic-Beta"]).toContain("custom-future-beta-2026-12-01");
    expect(headers["x-client-request-id"]).toBe("req-123");

    const native = detectClaudeCodeRequest(rawHeaders, body);
    expect(native.confirmed).toBe(true);
    expect(selectClaudeBeta("claude-sonnet-5", body, { oauth: false, firstParty: true })).toContain("claude-code-20250219");
  });

  it("classifies unified rate-limit rejections, overage-only rejections, entitlement 429s, and 502 transport errors", () => {
    const futureSec = String(Math.floor(Date.now() / 1000) + 120);
    const quotaHeaders = {
      "anthropic-ratelimit-unified-status": "rejected",
      "anthropic-ratelimit-unified-5h-status": "rejected",
      "anthropic-ratelimit-unified-5h-reset": futureSec,
    };
    expect(isUnifiedRateLimitRejection(quotaHeaders)).toBe(true);
    expect(parseClaudeResetMs(quotaHeaders)).toBeGreaterThan(Date.now());
    expect(classifyClaudeError(429, "rate limited", quotaHeaders)).toMatchObject({
      requestScoped: false,
      errorScope: "quota",
    });

    const overageOnlyHeaders = {
      "anthropic-ratelimit-unified-status": "rejected",
      "anthropic-ratelimit-unified-5h-status": "allowed",
      "anthropic-ratelimit-unified-7d-status": "allowed",
      "anthropic-ratelimit-unified-overage-status": "rejected",
    };
    expect(isUnifiedRateLimitRejection(overageOnlyHeaders)).toBe(false);
    expect(classifyClaudeError(429, "fast request rejected: usage credits required", overageOnlyHeaders)).toEqual({
      requestScoped: true,
      errorScope: "entitlement",
    });

    expect(classifyClaudeError(502, "UND_ERR_SOCKET: other side closed", {})).toEqual({
      requestScoped: true,
      errorScope: "transport",
    });
    expect(classifyClaudeError(500, "internal error", {})).toBeNull();
  });
});
