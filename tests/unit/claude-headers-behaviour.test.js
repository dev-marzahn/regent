import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { DefaultExecutor } from "../../open-sse/executors/default.js";

function betaFlags(headers) {
  return (headers["Anthropic-Beta"] || headers["anthropic-beta"] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
}

describe("DefaultExecutor.buildHeaders — claude provider", () => {
  const executor = new DefaultExecutor("claude");

  it("sets version, CLI user-agent, auth scheme, and stream Accept header", () => {
    const apiHeaders = executor.buildHeaders({ apiKey: "sk-live-key" }, true);
    expect(apiHeaders["Anthropic-Version"] || apiHeaders["anthropic-version"]).toBe("2023-06-01");
    expect(apiHeaders["User-Agent"]).toBe("claude-cli/2.1.322 (external, sdk-cli)");
    expect(apiHeaders["x-api-key"]).toBe("sk-live-key");
    expect(apiHeaders["Authorization"]).toBeUndefined();
    expect(apiHeaders["Accept"]).toBe("text/event-stream");

    const oauthHeaders = executor.buildHeaders({ accessToken: "tok-abc" }, false);
    expect(oauthHeaders["Authorization"]).toBe("Bearer tok-abc");
    expect(oauthHeaders["x-api-key"]).toBeUndefined();
    expect(oauthHeaders["Accept"]).toBeUndefined();
  });

  it("gates heavy-agent beta flags by model family", async () => {
    await fc.assert(
      fc.property(fc.constantFrom("claude-opus-5", "claude-sonnet-5"), (model) => {
        const flags = betaFlags(
          executor.buildHeaders({ apiKey: "sk-test" }, true, undefined, model),
        );
        expect(flags).toContain("advanced-tool-use-2025-11-20");
        expect(flags).toContain("effort-2025-11-24");
      }),
    );

    await fc.assert(
      fc.property(fc.constantFrom("claude-haiku-4-5-20251001", "claude-fable-5"), (model) => {
        const flags = betaFlags(
          executor.buildHeaders({ apiKey: "sk-test" }, true, undefined, model),
        );
        expect(flags).not.toContain("advanced-tool-use-2025-11-20");
        expect(flags).not.toContain("effort-2025-11-24");
        expect(flags).toContain("claude-code-20250219");
      }),
    );
  });

  it("sets x-claude-code-session-id only for Claude OAuth tokens", () => {
    const body = {
      metadata: {
        user_id: '{"device_id":"d","account_uuid":"a","session_id":"sess-abc"}',
      },
    };
    const oauth = executor.buildHeaders(
      { accessToken: "sk-ant-oat-test-token" },
      true,
      undefined,
      "claude-opus-5",
      body,
    );
    expect(oauth["x-claude-code-session-id"]).toBe("sess-abc");

    const apiKey = executor.buildHeaders(
      { apiKey: "sk-ant-api03-xxx" },
      true,
      undefined,
      "claude-opus-5",
      body,
    );
    expect(apiKey["x-claude-code-session-id"]).toBeUndefined();
  });
});

describe("DefaultExecutor.buildHeaders — anthropic-compatible stripping", () => {
  it("strips first-party headers for non-Anthropic hosts while keeping model-gated betas", () => {
    const executor = new DefaultExecutor("anthropic-compatible-custom");
    const creds = {
      apiKey: "key",
      providerSpecificData: { baseUrl: "https://myproxy.example.com/v1" },
    };

    const claudeHeaders = executor.buildHeaders(creds, true, undefined, "claude-opus-5");
    expect(claudeHeaders["x-app"]).toBeUndefined();
    expect(claudeHeaders["X-App"]).toBeUndefined();
    expect(claudeHeaders["anthropic-dangerous-direct-browser-access"]).toBeUndefined();
    expect(claudeHeaders["Anthropic-Dangerous-Direct-Browser-Access"]).toBeUndefined();
    const claudeFlags = betaFlags(claudeHeaders);
    expect(claudeFlags).not.toContain("claude-code-20250219");
    expect(claudeFlags).toContain("context-management-2025-06-27");

    const nonClaudeFlags = betaFlags(executor.buildHeaders(creds, true, undefined, "kimi-k3"));
    expect(nonClaudeFlags).not.toContain("context-management-2025-06-27");
  });

  it("keeps official Anthropic headers when baseUrl is api.anthropic.com or empty", async () => {
    const executor = new DefaultExecutor("anthropic-compatible-official");
    await fc.assert(
      fc.property(fc.constantFrom("https://api.anthropic.com/v1", undefined), (baseUrl) => {
        const headers = executor.buildHeaders(
          { apiKey: "key", providerSpecificData: baseUrl ? { baseUrl } : {} },
          true,
        );
        expect(headers["Anthropic-Version"] || headers["anthropic-version"]).toBeDefined();
      }),
    );
  });
});
