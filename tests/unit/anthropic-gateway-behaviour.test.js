import { describe, expect, it } from "vite-plus/test";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { mergeAnthropicBeta } from "../../open-sse/providers/shared.js";
import { createErrorResult, unavailableResponse } from "../../open-sse/utils/error.js";
import { upstreamResponseHeaders } from "../../open-sse/utils/upstreamHeaders.js";

const betaFlags = (headers) =>
  (headers["Anthropic-Beta"] || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

describe("mergeAnthropicBeta", () => {
  it("unions and dedupes comma lists, ignoring blanks", () => {
    expect(mergeAnthropicBeta("a,b", " b , c ,", undefined, "")).toBe("a,b,c");
  });
});

describe("DefaultExecutor.buildHeaders() forwards client anthropic-beta", () => {
  it("keeps unknown client flags alongside the pinned set on claude", () => {
    const executor = new DefaultExecutor("claude");
    const rawHeaders = { "anthropic-beta": "safeguards-2026-09-01,context-1m-2025-08-07" };
    const flags = betaFlags(
      executor.buildHeaders({ apiKey: "k", rawHeaders }, true, undefined, "claude-opus-5"),
    );
    expect(flags).toContain("safeguards-2026-09-01");
    expect(flags).toContain("context-1m-2025-08-07");
    expect(flags).toContain("context-management-2025-06-27");
    expect(new Set(flags).size).toBe(flags.length);
  });

  it("forwards client flags on anthropic-compatible Claude models", () => {
    const executor = new DefaultExecutor("anthropic-compatible-custom");
    const creds = {
      apiKey: "k",
      rawHeaders: { "anthropic-beta": "safeguards-2026-09-01" },
      providerSpecificData: { baseUrl: "https://gw.example.com/v1" },
    };
    const flags = betaFlags(executor.buildHeaders(creds, true, undefined, "claude-sonnet-5"));
    expect(flags).toContain("safeguards-2026-09-01");
    expect(flags).not.toContain("claude-code-20250219");
  });

  it("forwards client flags on the anthropic provider", () => {
    const executor = new DefaultExecutor("anthropic");
    const flags = betaFlags(
      executor.buildHeaders(
        { apiKey: "k", rawHeaders: { "anthropic-beta": "safeguards-2026-09-01" } },
        true,
        undefined,
        "claude-sonnet-5",
      ),
    );
    expect(flags).toContain("safeguards-2026-09-01");
  });
});

describe("client beta flags on the anthropic provider", () => {
  const CLIENT_FLAGS =
    "claude-code-20250219,redact-thinking-2026-02-12,some-new-flag-2026-12-01,timing-2026-09-09";
  const ALL_FLAGS =
    "claude-code-20250219,interleaved-thinking-2025-05-14,redact-thinking-2026-02-12,some-new-flag-2026-12-01,timing-2026-09-09";
  const WITHOUT_HIDDEN_THINKING =
    "claude-code-20250219,interleaved-thinking-2025-05-14,some-new-flag-2026-12-01,timing-2026-09-09";
  const claudeCode = { "x-app": "cli", "user-agent": "claude-cli/2.1.300 (external, cli)" };
  const otherClient = { "user-agent": "my-app/1.0" };
  const metadata = {
    user_id: JSON.stringify({ session_id: "0f8fad5b-d9cb-469f-a165-70867728950e" }),
  };
  const asking = (display) => ({ metadata, thinking: { type: "adaptive", display } });
  const nestedTooDeep = JSON.parse(`${"[".repeat(100_000)}${"]".repeat(100_000)}`);

  it.each([
    ["Claude Code, summarized", claudeCode, asking("summarized"), WITHOUT_HIDDEN_THINKING],
    ["Claude Code, updates", claudeCode, asking("updates"), WITHOUT_HIDDEN_THINKING],
    ["Claude Code, another display", claudeCode, asking("omitted"), ALL_FLAGS],
    ["Claude Code, no display", claudeCode, { metadata }, ALL_FLAGS],
    ["another client, summarized", otherClient, asking("summarized"), ALL_FLAGS],
    ["no body", claudeCode, null, ALL_FLAGS],
    [
      "a body too deep to read",
      claudeCode,
      { ...asking("summarized"), system: nestedTooDeep },
      ALL_FLAGS,
    ],
  ])("%s", (_name, client, body, sent) => {
    const rawHeaders = { ...client, "anthropic-beta": CLIENT_FLAGS };
    const credentials = { apiKey: "k", rawHeaders };
    const headers = new DefaultExecutor("anthropic").buildHeaders(
      credentials,
      true,
      undefined,
      "claude-opus-5-5",
      body,
    );
    expect(headers["Anthropic-Beta"]).toBe(sent);
  });
});

describe("upstream response header forwarding", () => {
  const upstream = new Headers({
    "retry-after": "12",
    "x-should-retry": "false",
    "anthropic-ratelimit-unified-status": "rejected",
    "anthropic-ratelimit-unified-reset": "1790000000",
    "set-cookie": "secret=1",
    "content-length": "99",
  });

  it("picks only retry and ratelimit headers", () => {
    expect(upstreamResponseHeaders(upstream)).toEqual({
      "retry-after": "12",
      "x-should-retry": "false",
      "anthropic-ratelimit-unified-status": "rejected",
      "anthropic-ratelimit-unified-reset": "1790000000",
    });
    expect(upstreamResponseHeaders(undefined)).toEqual({});
  });

  it("attaches them to error results", () => {
    const { response } = createErrorResult(
      429,
      "limited",
      undefined,
      upstreamResponseHeaders(upstream),
    );
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(response.headers.get("anthropic-ratelimit-unified-status")).toBe("rejected");
    expect(response.headers.get("set-cookie")).toBeNull();
  });

  it("keeps the gateway retry-after on all-accounts-limited responses", () => {
    const retryAt = new Date(Date.now() + 30000).toISOString();
    const res = unavailableResponse(503, "busy", retryAt, "30s", upstreamResponseHeaders(upstream));
    expect(Number(res.headers.get("retry-after"))).toBeGreaterThan(20);
    expect(res.headers.get("anthropic-ratelimit-unified-reset")).toBe("1790000000");
  });
});
