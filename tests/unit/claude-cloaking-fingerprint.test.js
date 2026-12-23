import { describe, it, expect } from "vite-plus/test";
import { hasClaudeBillingHeader, withClaudeBillingHeader } from "@regent/providers";
import { detectClaudeCodeRequest } from "../../open-sse/utils/claudeCodeDetection.js";
import { selectClaudeBeta } from "../../open-sse/utils/claudeBeta.js";
import { applyClaudeRequestHeaders } from "../../open-sse/utils/claudeRequestHeaders.js";
import { isUnifiedRateLimitRejection, parseClaudeResetMs, classifyClaudeError } from "../../open-sse/utils/claudeErrors.js";
import { isOfficialAnthropicBase, needsClaudeIdentity } from "../../open-sse/utils/claudeIdentity.js";
import { sanitizeClaudeRequestParams, finalizeClaudeRequest } from "../../open-sse/utils/claudeCloaking.js";

describe("claudeCloaking fingerprint and request shaping", () => {
  it("identifies official Anthropic hosts and rejects third-party relays", () => {
    expect(isOfficialAnthropicBase("https://api.anthropic.com/v1/messages")).toBe(true);
    expect(isOfficialAnthropicBase("https://proxy.example.com/v1/messages")).toBe(false);
    expect(isOfficialAnthropicBase("not-a-url")).toBe(false);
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
    expect(finalized.system[0].text).toMatch(/^x-anthropic-billing-header:.* cch=[0-9a-f]{5};$/);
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
    expect(hasClaudeBillingHeader(thirdParty)).toBe(false);
  });

  it("applies Claude request headers and selects model-appropriate beta flags", () => {
    const headers = {};
    const request = {
      model: "claude-opus-5-5",
      speed: "fast",
      thinking: { type: "adaptive", display: "updates" },
      messages: [{ role: "user", content: "hi" }],
    };
    const body = withClaudeBillingHeader(request, "2.1.337", "cli");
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
