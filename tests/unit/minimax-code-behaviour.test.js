import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { PROVIDERS, PROVIDER_OAUTH } from "../../open-sse/config/providers.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { getThinkingLevels } from "../../open-sse/providers/thinkingLevels.js";
import { applyThinking } from "../../open-sse/translator/concerns/thinkingUnified.js";
import { createMinimaxCodeProvider } from "../../src/lib/oauth/providers/minimax-code-shared.js";
import {
  MinimaxCodeExecutor,
  normalizeQuotaResponse,
} from "../../open-sse/executors/minimax-code.js";
import { getExecutor } from "../../open-sse/executors/index.js";
import { refreshMiniMaxCodeToken } from "../../open-sse/services/tokenRefresh.js";

describe("minimax-code registry wiring", () => {
  it("declares claude transport with adaptive thinking and combined bearer auth", () => {
    const t = PROVIDERS["minimax-code"];
    expect(t.format).toBe("claude");
    expect(t.thinkingFormat).toBe("claude-adaptive");
    expect(t.baseUrl).toBe("https://agent.minimax.cn/mavis/api/v1/llm/v1/messages");
    expect(t.auth.combined).toBe(true);
    expect(t.auth.scheme).toBe("bearer");
    expect(t.auth.hooks).toContain("minimaxHeaders");
    expect(t.auth.anthropicVersion).toBe(true);
    expect(t.headers["User-Agent"]).toBe("MiniMaxAgent");
    expect(t.headers["X-Mavis-Agent-Id"]).toBe("main");
  });

  it("global site points at agent.minimax.io with its own OAuth token URL", () => {
    const t = PROVIDERS["minimax-code-global"];
    expect(t.baseUrl).toBe("https://agent.minimax.io/mavis/api/v1/llm/v1/messages");
    expect(t.thinkingFormat).toBe("claude-adaptive");
    expect(PROVIDER_OAUTH["minimax-code"].tokenUrl).toBe("https://account.minimax.cn/oauth2/token");
    expect(PROVIDER_OAUTH["minimax-code-global"].tokenUrl).toBe(
      "https://account.minimax.io/oauth2/token",
    );
    expect(PROVIDER_OAUTH["minimax-code"].refreshLeadMs).toBe(10 * 60 * 1000);
  });
});

describe("minimax-code capabilities and thinking levels", () => {
  it("exposes forced-adaptive efforts and vision for M3.1-Flash-Preview", () => {
    const caps = getCapabilitiesForModel("minimax-code", "MiniMax-M3.1-Flash-Preview");
    expect(caps.reasoning).toBe(true);
    expect(caps.thinkingFormat).toBe("claude-adaptive");
    expect(caps.thinkingCanDisable).toBe(false);
    expect(caps.vision).toBe(true);
    expect(getThinkingLevels("minimax-code", "MiniMax-M3.1-Flash-Preview")).toEqual([
      "low",
      "medium",
      "high",
      "xhigh",
      "max",
    ]);
  });

  it("allows disabling thinking on M3 and forbids disabling on M2.7", () => {
    expect(getThinkingLevels("minimax-code", "MiniMax-M3")).toEqual(["none", "high"]);
    expect(getCapabilitiesForModel("minimax-code", "MiniMax-M2.7").thinkingCanDisable).toBe(false);
    expect(getThinkingLevels("minimax-code", "MiniMax-M2.7")).not.toContain("none");
  });

  it("shares the capability table with minimax-code-global", () => {
    expect(
      getCapabilitiesForModel("minimax-code-global", "MiniMax-M3.1-Flash-Preview").thinkingFormat,
    ).toBe("claude-adaptive");
  });
});

describe("minimax-code thinking wire body", () => {
  it("maps an effort level to effort-only wire shape for forced-adaptive models", () => {
    const body = { model: "MiniMax-M3.1-Flash-Preview", messages: [] };
    applyThinking("claude", "MiniMax-M3.1-Flash-Preview(xhigh)", body, "minimax-code");
    expect(body.thinking).toBeUndefined();
    expect(body.output_config.effort).toBe("xhigh");
  });

  it("maps none on a switchable model to disabled thinking without effort", () => {
    const body = { model: "MiniMax-M3", messages: [] };
    applyThinking("claude", "MiniMax-M3(none)", body, "minimax-code");
    expect(body.thinking).toEqual({ type: "disabled" });
    expect(body.output_config).toBeUndefined();
  });

  it("sends adaptive thinking with effort for a switchable model", () => {
    const body = { model: "MiniMax-M3", messages: [] };
    applyThinking("claude", "MiniMax-M3(high)", body, "minimax-code");
    expect(body.thinking).toEqual({ type: "adaptive" });
    expect(body.output_config.effort).toBe("high");
  });
});

describe("minimax-code OAuth device flow", () => {
  const provider = createMinimaxCodeProvider({ account: "https://account.minimax.cn" });
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("posts PKCE S256 params and polls by device_code when device_code is returned", async () => {
    const calls = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      calls.push({ url: String(url), form: new URLSearchParams(init.body) });
      if (calls.length === 1) {
        return new Response(
          JSON.stringify({
            device_code: "dev-1",
            user_code: "ABCD-1234",
            verification_uri: "https://account.minimax.cn/activate",
            expires_in: 300,
            interval: 5,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: "pending" }), { status: 200 });
    });

    const d = await provider.requestDeviceCode(provider.config, "challenge-xyz");
    expect(calls[0].url).toBe("https://account.minimax.cn/oauth2/device/code");
    expect(calls[0].form.get("client_id")).toBe("mcode-public");
    expect(calls[0].form.get("scope")).toBe("agent.default");
    expect(calls[0].form.get("audience")).toBe("agent-backend");
    expect(calls[0].form.get("code_challenge")).toBe("challenge-xyz");
    expect(calls[0].form.get("code_challenge_method")).toBe("S256");
    expect(d.device_code).toBe("dev-1");
    expect(d.interval).toBe(5);
    expect(d.expires_in).toBe(300);

    await provider.pollToken(provider.config, d.device_code, "verifier", d);
    expect(calls[1].form.get("device_code")).toBe("dev-1");
    expect(calls[1].form.get("grant_type")).toBe("urn:ietf:params:oauth:grant-type:device_code");
  });

  it("falls back to user_code polling when device_code is omitted", async () => {
    const bodies = [];
    globalThis.fetch = vi.fn(async (_url, init) => {
      bodies.push(new URLSearchParams(init.body));
      if (bodies.length === 1) {
        return new Response(
          JSON.stringify({
            user_code: "XYZ-9",
            verification_uri: "https://account.minimax.cn/activate",
            expired_in: Date.now() + 60_000,
            interval: 1500,
          }),
          { status: 200 },
        );
      }
      return new Response(JSON.stringify({ status: "pending" }), { status: 200 });
    });

    const d = await provider.requestDeviceCode(provider.config, "challenge-xyz");
    expect(d.device_code).toBe("XYZ-9");
    expect(d.interval).toBe(2);
    expect(d.expires_in).toBeGreaterThan(55);

    await provider.pollToken(provider.config, d.device_code, "verifier", d);
    expect(bodies[1].get("user_code")).toBe("XYZ-9");
    expect(bodies[1].get("device_code")).toBeNull();
  });

  it("maps MiniMax poll status envelopes to OAuth error fields", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ status: "pending" }), { status: 200 }),
    );
    let r = await provider.pollToken(provider.config, "dev-1", "verifier", {});
    expect(r.ok).toBe(true);
    expect(r.data.error).toBe("authorization_pending");

    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ status: "slow_down" }), { status: 200 }),
    );
    r = await provider.pollToken(provider.config, "dev-1", "verifier", {});
    expect(r.data.error).toBe("slow_down");

    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ error: "authorization_pending" }), { status: 400 }),
    );
    r = await provider.pollToken(provider.config, "dev-1", "verifier", {});
    expect(r.data.error).toBe("authorization_pending");
  });

  it("normalizes the token response in mapTokens", () => {
    const t = provider.mapTokens({ access_token: "at", refresh_token: "rt", expires_in: 3600 });
    expect(t).toEqual({ accessToken: "at", refreshToken: "rt", expiresIn: 3600 });
  });
});

describe("minimax-code refresh handler and executor", () => {
  const originalFetch = globalThis.fetch;

  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("routes executor refreshCredentials through the provider OAuth endpoint", async () => {
    const calls = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      calls.push({ url: String(url), body: new URLSearchParams(init.body) });
      return new Response(
        JSON.stringify({ access_token: "a2", refresh_token: "r2", expires_in: 3600 }),
        { status: 200 },
      );
    });

    const ex = getExecutor("minimax-code-global");
    expect(ex).toBeInstanceOf(MinimaxCodeExecutor);
    expect(getExecutor("minimax-code-global")).toBe(ex);
    const out = await ex.refreshCredentials({ refreshToken: "r1" });
    expect(calls[0].url).toBe("https://account.minimax.io/oauth2/token");
    expect(calls[0].body.get("grant_type")).toBe("refresh_token");
    expect(out).toEqual({ accessToken: "a2", refreshToken: "r2", expiresIn: 3600 });
  });

  it("posts the mcode grant and rotates the refresh token", async () => {
    const calls = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      calls.push({ url: String(url), body: new URLSearchParams(init.body) });
      return new Response(
        JSON.stringify({ access_token: "a2", refresh_token: "r2", expires_in: 3600 }),
        { status: 200 },
      );
    });
    const out = await refreshMiniMaxCodeToken("minimax-code", "r1");
    expect(calls[0].url).toBe("https://account.minimax.cn/oauth2/token");
    expect(calls[0].body.get("grant_type")).toBe("refresh_token");
    expect(calls[0].body.get("client_id")).toBe("mcode-public");
    expect(calls[0].body.get("scope")).toBe("agent.default");
    expect(calls[0].body.get("audience")).toBe("agent-backend");
    expect(out).toEqual({ accessToken: "a2", refreshToken: "r2", expiresIn: 3600 });
  });

  it("returns invalid_grant on 400 reuse and null on transient 5xx failures", async () => {
    globalThis.fetch = vi.fn(
      async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 }),
    );
    expect(await refreshMiniMaxCodeToken("minimax-code", "spent")).toEqual({
      error: "invalid_grant",
    });

    globalThis.fetch = vi.fn(async () => new Response("boom", { status: 502 }));
    expect(await refreshMiniMaxCodeToken("minimax-code", "r-transient")).toBeNull();
  });

  it("dedupes concurrent refreshes of the same refresh token", async () => {
    let hits = 0;
    let releaseFetch;
    const gate = new Promise((resolve) => {
      releaseFetch = resolve;
    });
    globalThis.fetch = vi.fn(async () => {
      hits++;
      await gate;
      return new Response(
        JSON.stringify({ access_token: "a2", refresh_token: "r2", expires_in: 3600 }),
        { status: 200 },
      );
    });
    const pending = Promise.all([
      refreshMiniMaxCodeToken("minimax-code", "shared"),
      refreshMiniMaxCodeToken("minimax-code", "shared"),
    ]);
    releaseFetch();
    const [a, b] = await pending;
    expect(hits).toBe(1);
    expect(a).toEqual(b);
  });
});

describe("minimax-code executor quota normalization", () => {
  const jsonResponse = (status, body) =>
    new Response(typeof body === "string" ? body : JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });

  it("rewrites 402 and 403 credits refusals to 429 rate_limit_error", async () => {
    for (const status of [402, 403]) {
      const res = await normalizeQuotaResponse(
        jsonResponse(status, {
          error: { message: "积分不足，请充值或签到" },
        }),
      );
      expect(res.status).toBe(429);
      const v = await res.json();
      expect(v.error.type).toBe("rate_limit_error");
      expect(v.error.message).toContain("积分不足");
    }
  });

  it("matches balance refusals in English and raw Chinese bodies", async () => {
    const a = await normalizeQuotaResponse(jsonResponse(403, { message: "insufficient balance" }));
    expect(a.status).toBe(429);
    const b = await normalizeQuotaResponse(jsonResponse(402, "额度已用完"));
    expect(b.status).toBe(429);
  });

  it("passes non-quota 403, 429, and 500 statuses through intact", async () => {
    const authRes = await normalizeQuotaResponse(
      jsonResponse(403, { error: { message: "invalid token" } }),
    );
    expect(authRes.status).toBe(403);
    expect((await authRes.json()).error.message).toBe("invalid token");

    expect(
      (await normalizeQuotaResponse(jsonResponse(429, { error: { message: "slow down" } }))).status,
    ).toBe(429);
    expect(
      (await normalizeQuotaResponse(jsonResponse(500, { error: { message: "x" } }))).status,
    ).toBe(500);
  });
});
