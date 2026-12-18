import { describe, it, expect, vi, beforeEach } from "vite-plus/test";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("getUsageForProvider(clinepass)", () => {
  const USAGE_URL = "https://api.cline.bot/api/v1/users/me/plan/usage-limits";
  const SAMPLE_LIMITS = {
    success: true,
    data: {
      limits: [
        { type: "five_hour", percentUsed: 15, resetsAt: "2026-11-10T04:13:33.669456539Z" },
        { type: "weekly", percentUsed: 92, resetsAt: "2026-11-14T02:29:15.672222629Z" },
        { type: "monthly", percentUsed: 46, resetsAt: "2026-12-07T02:29:15.674628879Z" },
      ],
    },
  };

  it.each([
    {
      name: "prefixes OAuth tokens with workos:",
      credentials: { accessToken: "eyJpeg.eyJbG.sig" },
      authorization: "Bearer workos:eyJpeg.eyJbG.sig",
    },
    {
      name: "keeps an existing workos: prefix",
      credentials: { accessToken: "workos:eyJpeg.eyJbG.sig" },
      authorization: "Bearer workos:eyJpeg.eyJbG.sig",
    },
    {
      name: "uses a plain Bearer for API keys over the access token",
      credentials: { apiKey: "clp_1234567890abcdef", accessToken: "eyJpeg.should.not.be.used" },
      authorization: "Bearer clp_1234567890abcdef",
    },
  ])("GETs usage-limits and $name", async ({ credentials, authorization }) => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse(SAMPLE_LIMITS));

    const usage = await getUsageForProvider({ provider: "clinepass", ...credentials });

    const [url, opts] = proxyAwareFetch.mock.calls[0];
    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("ClinePass");
    expect(url).toBe(USAGE_URL);
    expect(opts.method).toBe("GET");
    expect(opts.headers.Authorization).toBe(authorization);
  });

  it("maps percentUsed windows to remainingPercentage quotas", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse(SAMPLE_LIMITS));

    const usage = await getUsageForProvider({
      provider: "clinepass",
      accessToken: "workos:eyJpeg.eyJbG.sig",
    });

    expect(usage.quotas["Session (5h)"]).toMatchObject({
      used: 15,
      total: 100,
      remainingPercentage: 85,
      resetAt: "2026-11-10T04:13:33.669Z",
    });
    expect(usage.quotas["Weekly (7d)"]).toMatchObject({
      used: 92,
      total: 100,
      remainingPercentage: 8,
    });
    expect(usage.quotas.Monthly).toMatchObject({
      used: 46,
      total: 100,
      remainingPercentage: 54,
    });
    expect(usage.quotas["Session (5h)"].remaining).toBeUndefined();
  });

  it("returns an auth-expired message on 401", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ error: "Unauthorized" }, 401));

    const usage = await getUsageForProvider({
      provider: "clinepass",
      accessToken: "workos:dead.token",
    });

    expect(usage.quotas).toBeUndefined();
    expect(usage.message).toMatch(/authentication expired|re-authorize/i);
  });

  it("returns a soft message when no credentials are present", async () => {
    const usage = await getUsageForProvider({ provider: "clinepass" });

    expect(proxyAwareFetch).not.toHaveBeenCalled();
    expect(usage.message).toMatch(/access token or API key/i);
  });
});

describe("getUsageForProvider(commandcode)", () => {
  const BASE = "https://api.commandcode.ai";
  const WHOAMI = {
    user: { name: "Hieu", email: "hieu@example.com" },
    org: { id: "org_1", name: "personal" },
  };

  function mockCommandCode({ whoami = WHOAMI, credits, subscription }) {
    proxyAwareFetch.mockImplementation(async (url) => {
      const u = String(url);
      if (u.includes("/alpha/whoami")) return jsonResponse(whoami);
      if (u.includes("/alpha/billing/credits")) return jsonResponse(credits);
      if (u.includes("/alpha/billing/subscriptions")) return jsonResponse(subscription);
      return jsonResponse({ error: `unexpected ${u}` }, 404);
    });
  }

  function mockGoatPlan() {
    mockCommandCode({
      credits: {
        credits: { monthlyCredits: 12.5, purchasedCredits: 1, freeCredits: 0.5 },
        windowLimits: {
          fiveHour: { used: 2, cap: 10, resetAt: Date.now() + 3_600_000, exceeded: false },
          weekly: { used: 20, cap: 70, resetAt: Date.now() + 86_400_000, exceeded: false },
        },
      },
      subscription: {
        data: {
          planId: "individual-goat",
          currentPeriodStart: "2026-09-01T00:00:00.000Z",
          currentPeriodEnd: "2026-10-01T00:00:00.000Z",
        },
      },
    });
  }

  it("returns a message when apiKey is missing", async () => {
    const usage = await getUsageForProvider({ provider: "commandcode" });

    expect(usage.message).toMatch(/api key/i);
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("GETs whoami, credits, and subscriptions with Bearer apiKey", async () => {
    mockGoatPlan();

    const usage = await getUsageForProvider({ provider: "commandcode", apiKey: "user_test" });

    const urls = proxyAwareFetch.mock.calls.map(([url]) => String(url));
    const headers = proxyAwareFetch.mock.calls[0][1].headers;
    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("GOAT");
    expect(urls.some((u) => u.startsWith(`${BASE}/alpha/whoami`))).toBe(true);
    expect(
      urls.some((u) => u.includes("/alpha/billing/credits") && u.includes("orgId=org_1")),
    ).toBe(true);
    expect(
      urls.some((u) => u.includes("/alpha/billing/subscriptions") && u.includes("orgId=org_1")),
    ).toBe(true);
    expect(headers.Authorization).toBe("Bearer user_test");
    for (const [, options] of proxyAwareFetch.mock.calls) {
      expect(options.headers["x-command-code-version"]).toBe("1.96.1");
      expect(options.headers["User-Agent"]).toBe("cli");
    }
  });

  it("maps remaining credits against the plan cap and rate windows", async () => {
    mockGoatPlan();

    const usage = await getUsageForProvider({ provider: "commandcode", apiKey: "user_test" });

    expect(usage.quotas.Credits).toMatchObject({
      used: 56,
      total: 70,
      percentage: 80,
      unlimited: false,
    });
    expect(usage.quotas["Session (5h)"]).toMatchObject({
      used: 2,
      total: 10,
      percentage: 20,
      unlimited: false,
    });
    expect(usage.quotas.Weekly).toMatchObject({ used: 20, total: 70, percentage: 29 });
    expect(new Date(usage.quotas.Credits.resetAt).toISOString()).toBe("2026-10-01T00:00:00.000Z");
  });

  it.each([
    { planId: "go", monthlyCredits: 6.39, usedCredits: 3.61 },
    { planId: "individual-go-v1", monthlyCredits: 6.389691728, usedCredits: 3.610308272 },
  ])("recognizes the Go plan id $planId", async ({ planId, monthlyCredits, usedCredits }) => {
    mockCommandCode({
      whoami: { user: {}, org: null },
      credits: { credits: { monthlyCredits, purchasedCredits: 0, freeCredits: 0 } },
      subscription: { data: { planId, currentPeriodEnd: "2026-10-29T07:18:18.000Z" } },
    });

    const usage = await getUsageForProvider({ provider: "commandcode", apiKey: "user_test" });

    expect(usage.plan).toBe("Go");
    expect(usage.quotas.Credits).toMatchObject({
      total: 10,
      remaining: monthlyCredits,
      unlimited: false,
    });
    expect(usage.quotas.Credits.used).toBeCloseTo(usedCredits, 10);
  });

  it("reports idle and partially used rate windows on the Go plan", async () => {
    mockCommandCode({
      whoami: { user: {}, org: null },
      credits: {
        credits: { monthlyCredits: 6.389691728, purchasedCredits: 0, freeCredits: 0 },
        windowLimits: {
          fiveHour: { used: 0, cap: 3, resetAt: 0 },
          weekly: { used: 2.296017498, cap: 6, resetAt: 1792683377745 },
        },
      },
      subscription: {
        data: { planId: "individual-go-v1", currentPeriodEnd: "2026-10-29T07:18:18.000Z" },
      },
    });

    const usage = await getUsageForProvider({ provider: "commandcode", apiKey: "user_test" });

    expect(usage.quotas.Credits.percentage).toBe(36);
    expect(usage.quotas["Session (5h)"]).toMatchObject({
      used: 0,
      total: 3,
      percentage: 0,
      emptyMessage: "No usage in this window",
    });
    expect(usage.quotas.Weekly).toMatchObject({ used: 2.296017498, total: 6, percentage: 38 });
  });

  it("returns an auth message on 401", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401));

    const usage = await getUsageForProvider({ provider: "commandcode", apiKey: "bad" });

    expect(usage.message).toMatch(/auth|key|login/i);
  });
});

describe("getUsageForProvider(cursor)", () => {
  const PERIOD_URL = "https://api2.cursor.sh/aiserver.v1.DashboardService/GetCurrentPeriodUsage";
  const PLAN_URL = "https://api2.cursor.sh/aiserver.v1.DashboardService/GetPlanInfo";
  const PERIOD_USAGE = {
    billingCycleStart: "1768399334000",
    billingCycleEnd: "1771077734000",
    planUsage: {
      totalSpend: 23222,
      includedSpend: 23222,
      bonusSpend: 0,
      remaining: 16778,
      limit: 40000,
      autoPercentUsed: 10,
      apiPercentUsed: 46.444,
      totalPercentUsed: 58.055,
    },
    spendLimitUsage: {
      individualLimit: 10000,
      individualUsed: 2500,
      individualRemaining: 7500,
      limitType: "user",
    },
  };

  it("POSTs GetCurrentPeriodUsage with Connect JSON headers", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(PERIOD_USAGE))
      .mockResolvedValueOnce(jsonResponse({ planInfo: { planName: "Pro+" } }));

    const usage = await getUsageForProvider({
      provider: "cursor",
      accessToken: "cursor-token",
      providerSpecificData: { machineId: "machine-1" },
    });

    const [periodUrl, periodOpts] = proxyAwareFetch.mock.calls[0];
    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("Cursor Pro+");
    expect(periodUrl).toBe(PERIOD_URL);
    expect(periodOpts.method).toBe("POST");
    expect(periodOpts.body).toBe("{}");
    expect(periodOpts.headers["content-type"]).toBe("application/json");
    expect(periodOpts.headers.authorization).toMatch(/^Bearer /);
    expect(proxyAwareFetch.mock.calls[1][0]).toBe(PLAN_URL);
  });

  it("maps cents to USD without absolute remaining", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(PERIOD_USAGE))
      .mockResolvedValueOnce(jsonResponse({ planInfo: { planName: "Ultra" } }));

    const usage = await getUsageForProvider({ provider: "cursor", accessToken: "cursor-token" });

    expect(usage.quotas["Plan (USD)"]).toMatchObject({
      used: 232.22,
      total: 400,
      remainingPercentage: expect.closeTo(41.945, 3),
    });
    expect(usage.quotas["Plan (USD)"].remaining).toBeUndefined();
    expect(usage.quotas["On-demand (USD)"]).toMatchObject({
      used: 25,
      total: 100,
      remainingPercentage: 75,
    });
    expect(usage.quotas["Auto models (%)"].used).toBe(10);
    expect(usage.quotas["Named models (%)"].used).toBe(46.444);
  });

  it("falls back to /auth/usage request buckets when plan spend is empty", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({}))
      .mockResolvedValueOnce(
        jsonResponse({
          "gpt-4": { numRequests: 20, maxRequestUsage: 500 },
          startOfMonth: "2026-06-25T05:42:21.000Z",
        }),
      )
      .mockResolvedValueOnce(jsonResponse({ planInfo: { planName: "Enterprise" } }));

    const usage = await getUsageForProvider({ provider: "cursor", accessToken: "cursor-token" });

    expect(usage.quotas["gpt-4 requests"]).toMatchObject({
      used: 20,
      total: 500,
      remainingPercentage: 96,
    });
  });

  it("returns a message on missing token and on 401", async () => {
    const missing = await getUsageForProvider({ provider: "cursor" });
    expect(missing.message).toMatch(/token/i);
    expect(proxyAwareFetch).not.toHaveBeenCalled();

    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ error: "no" }, 401));
    const auth = await getUsageForProvider({ provider: "cursor", accessToken: "bad" });
    expect(auth.message).toMatch(/auth|reconnect/i);
  });
});

describe("getUsageForProvider(deepseek)", () => {
  const BALANCE_URL = "https://api.deepseek.com/user/balance";
  const ACTIVE_BALANCE = {
    is_available: true,
    balance_infos: [
      {
        currency: "USD",
        total_balance: "12.50",
        granted_balance: "2.50",
        topped_up_balance: "10.00",
      },
      {
        currency: "CNY",
        total_balance: "0.00",
        granted_balance: "0.00",
        topped_up_balance: "0.00",
      },
    ],
  };

  it("GETs /user/balance with Bearer apiKey", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse(ACTIVE_BALANCE));

    const usage = await getUsageForProvider({ provider: "deepseek", apiKey: "sk-ds-test" });

    const [url, opts] = proxyAwareFetch.mock.calls[0];
    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("DeepSeek");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(url).toBe(BALANCE_URL);
    expect(opts.method).toBe("GET");
    expect(opts.headers.Authorization).toBe("Bearer sk-ds-test");
  });

  it("maps balances without absolute remaining and keeps zero-balance currencies", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse(ACTIVE_BALANCE));

    const usage = await getUsageForProvider({ provider: "deepseek", apiKey: "sk-ds-test" });

    expect(usage.quotas["Balance (USD)"]).toMatchObject({
      used: 0,
      total: 12.5,
      remainingPercentage: 100,
      isCreditBalance: true,
      currency: "USD",
    });
    expect(usage.quotas["Balance (USD)"].remaining).toBeUndefined();
    expect(usage.quotas["Balance (CNY)"]).toMatchObject({
      used: 0,
      total: 0,
      remainingPercentage: 0,
    });
  });

  it("marks the plan unavailable when is_available is false", async () => {
    proxyAwareFetch.mockResolvedValueOnce(
      jsonResponse({
        is_available: false,
        balance_infos: [
          { currency: "USD", total_balance: "0", granted_balance: "0", topped_up_balance: "0" },
        ],
      }),
    );

    const usage = await getUsageForProvider({ provider: "deepseek", apiKey: "sk-ds-test" });

    expect(usage.plan).toMatch(/insufficient|unavailable/i);
    expect(usage.quotas["Balance (USD)"].remainingPercentage).toBe(0);
  });

  it("returns a message on missing key and on 401", async () => {
    const missing = await getUsageForProvider({ provider: "deepseek" });
    expect(missing.message).toMatch(/api key/i);
    expect(proxyAwareFetch).not.toHaveBeenCalled();

    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ error: "no" }, 401));
    const auth = await getUsageForProvider({ provider: "deepseek", apiKey: "bad" });
    expect(auth.message).toMatch(/auth|key|401/i);
  });
});

describe("getUsageForProvider(synthetic)", () => {
  const SYNTHETIC_URL = "https://api.synthetic.new/v2/quotas";
  const SAMPLE_SYNTHETIC_QUOTAS = {
    subscription: { limit: 500, requests: 0, renewsAt: "2026-11-11T20:20:15.616Z" },
    search: { hourly: { limit: 250, requests: 0, renewsAt: "2026-11-11T16:20:15.616Z" } },
    planWeeklyLimit: {
      nextRegenAt: "2026-11-11T18:29:44.000Z",
      percentRemaining: 84.23147714285714,
      nextRegenPercent: 2,
    },
  };

  it("GETs /v2/quotas with the Bearer key", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse(SAMPLE_SYNTHETIC_QUOTAS));

    const usage = await getUsageForProvider({ provider: "synthetic", apiKey: "syn_key_123" });

    const [url, opts] = proxyAwareFetch.mock.calls[0];
    expect(url).toBe(SYNTHETIC_URL);
    expect(opts.method).toBe("GET");
    expect(opts.headers.Authorization).toBe("Bearer syn_key_123");
    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("Synthetic");
  });

  it("parses the subscription, hourly search and weekly rows", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse(SAMPLE_SYNTHETIC_QUOTAS));

    const usage = await getUsageForProvider({ provider: "synthetic", apiKey: "syn_key_123" });

    expect(usage.quotas.Subscription).toEqual({
      used: 0,
      total: 500,
      remainingPercentage: 100,
      resetAt: "2026-11-11T20:20:15.616Z",
      unlimited: false,
    });
    expect(usage.quotas["Search (hourly)"]).toEqual({
      used: 0,
      total: 250,
      remainingPercentage: 100,
      resetAt: "2026-11-11T16:20:15.616Z",
      unlimited: false,
    });
    expect(usage.quotas.Weekly).toEqual({
      used: 15.77,
      total: 100,
      remainingPercentage: 84.23147714285714,
      resetAt: "2026-11-11T18:29:44.000Z",
      unlimited: false,
    });
  });

  it("counts used requests against the limit", async () => {
    proxyAwareFetch.mockResolvedValueOnce(
      jsonResponse({
        subscription: { limit: 500, requests: 125, renewsAt: "2026-11-11T20:20:15.616Z" },
        search: { hourly: { limit: 250, requests: 250, renewsAt: "2026-11-11T16:20:15.616Z" } },
      }),
    );

    const usage = await getUsageForProvider({ provider: "synthetic", apiKey: "syn_key_123" });

    expect(usage.quotas.Subscription).toMatchObject({
      used: 125,
      total: 500,
      remainingPercentage: 75,
    });
    expect(usage.quotas["Search (hourly)"]).toMatchObject({
      used: 250,
      total: 250,
      remainingPercentage: 0,
    });
    expect(usage.quotas.Weekly).toBeUndefined();
  });

  it("skips buckets with a zero limit instead of rendering 0/0", async () => {
    proxyAwareFetch.mockResolvedValueOnce(
      jsonResponse({
        subscription: { limit: 0, requests: 0, renewsAt: "2026-11-11T20:20:15.616Z" },
      }),
    );

    const usage = await getUsageForProvider({ provider: "synthetic", apiKey: "syn_key_123" });

    expect(usage.quotas).toEqual({});
    expect(usage.message).toMatch(/no quota data/i);
  });
});

describe("getUsageForProvider(deeprelay)", () => {
  const BALANCE_URL = "https://api.deeprelay.ai/v1/billing/balance";
  const USAGE_URL = "https://api.deeprelay.ai/v1/usage?bucket=day";
  const BALANCE = {
    balance_cents: 445,
    balance_dollars: 4.45,
    auto_pay_enabled: false,
    auto_pay_threshold_cents: 0,
    auto_pay_amount_cents: 0,
    burn_cents_per_hour: 0,
  };
  const EMPTY_USAGE = { data: [], next_cursor: null };

  it("reads the wallet balance from /v1/billing/balance", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(BALANCE))
      .mockResolvedValueOnce(jsonResponse(EMPTY_USAGE));

    const usage = await getUsageForProvider({ provider: "deeprelay", apiKey: "deeprelay_abc" });

    expect(proxyAwareFetch.mock.calls[0][0]).toBe(BALANCE_URL);
    expect(proxyAwareFetch.mock.calls[0][1].headers.Authorization).toBe("Bearer deeprelay_abc");
    expect(usage.plan).toBe("DeepRelay");
    expect(usage.quotas["Balance ($)"]).toEqual({
      used: 0,
      total: 4.45,
      remainingPercentage: 100,
      resetAt: null,
      unlimited: false,
      unit: "USD",
    });
  });

  it("omits the spend and burn rows when the usage history is empty", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(BALANCE))
      .mockResolvedValueOnce(jsonResponse(EMPTY_USAGE));

    const usage = await getUsageForProvider({ provider: "deeprelay", apiKey: "deeprelay_abc" });

    expect(Object.keys(usage.quotas)).toEqual(["Balance ($)"]);
  });

  it("sums data[].cost_cents into an unlimited Spend (30d) row", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse(BALANCE)).mockResolvedValueOnce(
      jsonResponse({
        data: [
          { bucket_start: "2026-11-09T00:00:00.000Z", cost_cents: 120 },
          { bucket_start: "2026-11-10T00:00:00.000Z", cost_cents: 355 },
        ],
        next_cursor: null,
      }),
    );

    const usage = await getUsageForProvider({ provider: "deeprelay", apiKey: "deeprelay_abc" });

    expect(usage.quotas["Spend (30d)"]).toEqual({
      used: 4.75,
      total: 0,
      remainingPercentage: 100,
      resetAt: null,
      unlimited: true,
      unit: "USD",
      windowStart: "2026-11-09T00:00:00.000Z",
    });
    expect(proxyAwareFetch.mock.calls[1][0]).toBe(USAGE_URL);
  });

  it("adds a Burn rate ($/h) row only when the account reports burn", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({ ...BALANCE, burn_cents_per_hour: 250 }))
      .mockResolvedValueOnce(jsonResponse(EMPTY_USAGE));

    const usage = await getUsageForProvider({ provider: "deeprelay", apiKey: "deeprelay_abc" });

    expect(usage.quotas["Burn rate ($/h)"]).toEqual({
      used: 2.5,
      total: 0,
      remainingPercentage: 100,
      resetAt: null,
      unlimited: true,
      unit: "USD",
    });
  });

  it("falls back to balance_cents when balance_dollars is absent", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({ balance_cents: 445 }))
      .mockResolvedValueOnce(jsonResponse(EMPTY_USAGE));

    const usage = await getUsageForProvider({ provider: "deeprelay", apiKey: "deeprelay_abc" });

    expect(usage.quotas["Balance ($)"].total).toBe(4.45);
  });

  it("still returns the balance when the usage endpoint fails", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(BALANCE))
      .mockRejectedValueOnce(new Error("usage endpoint down"));

    const usage = await getUsageForProvider({ provider: "deeprelay", apiKey: "deeprelay_abc" });

    expect(usage.message).toBeUndefined();
    expect(usage.quotas["Balance ($)"].total).toBe(4.45);
  });
});

describe("gateway usage error paths", () => {
  const failWith = (status, body) => () => jsonResponse(body, status);
  const htmlBody = () => new Response("<html>oops</html>", { status: 200 });
  const networkError = () => {
    throw new Error("ECONNRESET");
  };
  const scopeError = { error: { code: "insufficient_scope", message: "billing:read required" } };

  it.each([
    ["synthetic without a key", "synthetic", undefined, null, /api key/i],
    [
      "synthetic 401",
      "synthetic",
      "bad",
      failWith(401, { error: "unauthorized" }),
      /authentication failed/i,
    ],
    ["synthetic non-JSON body", "synthetic", "k", htmlBody, /not JSON/i],
    ["synthetic network error", "synthetic", "k", networkError, /ECONNRESET/],
    ["deeprelay without a key", "deeprelay", "", null, /api key/i],
    [
      "deeprelay 401",
      "deeprelay",
      "deeprelay_bad",
      failWith(401, { error: "unauthorized" }),
      /authentication failed/i,
    ],
    [
      "deeprelay 403 insufficient_scope",
      "deeprelay",
      "deeprelay_abc",
      failWith(403, scopeError),
      /billing:read/,
    ],
    [
      "deeprelay 403 without a scope error",
      "deeprelay",
      "deeprelay_abc",
      failWith(403, { error: "nope" }),
      /forbidden/i,
    ],
    [
      "deeprelay 500",
      "deeprelay",
      "deeprelay_abc",
      failWith(500, { error: "boom" }),
      /DeepRelay balance API error \(500\)/,
    ],
    ["deeprelay non-JSON body", "deeprelay", "deeprelay_abc", htmlBody, /not JSON/i],
    ["deeprelay network error", "deeprelay", "deeprelay_abc", networkError, /ECONNRESET/],
  ])(
    "returns a message without throwing for %s",
    async (_name, provider, apiKey, respond, message) => {
      if (respond) proxyAwareFetch.mockImplementation(async () => respond());

      const usage = await getUsageForProvider({ provider, apiKey });

      expect(usage.message).toMatch(message);
      expect(usage.quotas).toBeUndefined();
      expect(proxyAwareFetch).toHaveBeenCalledTimes(respond ? 1 : 0);
    },
  );
});

describe("getUsageForProvider(groq)", () => {
  const MODELS_URL = "https://api.groq.com/openai/v1/models";
  const RATE_LIMIT_HEADERS = {
    "x-ratelimit-limit-requests": "14400",
    "x-ratelimit-remaining-requests": "14370",
    "x-ratelimit-reset-requests": "2m59.56s",
    "x-ratelimit-limit-tokens": "18000",
    "x-ratelimit-remaining-tokens": "17997",
    "x-ratelimit-reset-tokens": "7.66s",
  };

  function modelsResponse(headers = {}, status = 200) {
    return new Response(JSON.stringify({ data: [] }), {
      status,
      headers: { "Content-Type": "application/json", ...headers },
    });
  }

  it("GETs the models endpoint with Bearer apiKey", async () => {
    proxyAwareFetch.mockResolvedValueOnce(modelsResponse(RATE_LIMIT_HEADERS));

    const usage = await getUsageForProvider({ provider: "groq", apiKey: "gsk_test" });

    const [url, opts] = proxyAwareFetch.mock.calls[0];
    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("Groq");
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(url).toBe(MODELS_URL);
    expect(opts.method).toBe("GET");
    expect(opts.headers.Authorization).toBe("Bearer gsk_test");
  });

  it("parses request and token rate-limit headers into quotas", async () => {
    proxyAwareFetch.mockResolvedValueOnce(modelsResponse(RATE_LIMIT_HEADERS));

    const usage = await getUsageForProvider({ provider: "groq", apiKey: "gsk_test" });

    expect(usage.quotas.Requests).toMatchObject({ used: 30, total: 14400, unlimited: false });
    expect(usage.quotas.Tokens).toMatchObject({ used: 3, total: 18000, unlimited: false });
    expect(new Date(usage.quotas.Requests.resetAt).getTime()).toBeGreaterThan(Date.now());
    expect(new Date(usage.quotas.Tokens.resetAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("returns a soft message when no rate-limit headers are present", async () => {
    proxyAwareFetch.mockResolvedValueOnce(modelsResponse());

    const usage = await getUsageForProvider({ provider: "groq", apiKey: "gsk_test" });

    expect(usage.error).toBeUndefined();
    expect(usage.message).toMatch(/no rate-limit data/i);
    expect(usage.quotas).toEqual({});
  });

  it("returns a message on missing key and on 401", async () => {
    const missing = await getUsageForProvider({ provider: "groq" });
    expect(missing.message).toMatch(/api key/i);
    expect(proxyAwareFetch).not.toHaveBeenCalled();

    proxyAwareFetch.mockResolvedValueOnce(jsonResponse({ error: "invalid_api_key" }, 401));
    const auth = await getUsageForProvider({ provider: "groq", apiKey: "bad" });
    expect(auth.message).toMatch(/auth|key/i);
  });
});

describe("getUsageForProvider(kimi)", () => {
  const KIMI_USAGE_URL = "https://api.kimi.com/coding/v1/usages";
  const ACTIVE_USAGE = {
    user: { membership: { level: "LEVEL_ADVANCED" } },
    usage: { limit: "100", used: "35", remaining: "65", resetTime: "2026-08-01T00:00:00Z" },
    limits: [
      {
        window: { type: "rate" },
        detail: { limit: "60", remaining: "40", resetTime: "2026-07-29T12:00:00Z" },
      },
    ],
  };

  it.each([
    {
      name: "OAuth sends Bearer and X-Msh headers",
      credentials: {
        accessToken: "tok-abc",
        providerSpecificData: { deviceId: "stable-device-1" },
      },
      expectedHeaders: {
        Authorization: "Bearer tok-abc",
        "X-Msh-Platform": expect.any(String),
        "X-Msh-Device-Id": "stable-device-1",
        "X-Msh-Version": expect.any(String),
      },
      absentHeaders: ["x-api-key"],
    },
    {
      name: "apikey sends x-api-key only",
      credentials: { apiKey: "sk-test-123" },
      expectedHeaders: { "x-api-key": "sk-test-123" },
      absentHeaders: ["Authorization", "X-Msh-Platform"],
    },
    {
      name: "apiKey wins over accessToken",
      credentials: { accessToken: "tok-abc", apiKey: "sk-prefer-me" },
      expectedHeaders: { "x-api-key": "sk-prefer-me" },
      absentHeaders: ["Authorization", "X-Msh-Platform"],
    },
  ])("auth selection: $name", async ({ credentials, expectedHeaders, absentHeaders }) => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse(ACTIVE_USAGE));

    const usage = await getUsageForProvider({ provider: "kimi", ...credentials });

    const [url, opts] = proxyAwareFetch.mock.calls[0];
    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("Allegro");
    expect(usage.quotas.Weekly).toMatchObject({ used: 35, total: 100, remainingPercentage: 65 });
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(url).toBe(KIMI_USAGE_URL);
    expect(opts.method).toBe("GET");
    expect(opts.headers).toMatchObject(expectedHeaders);
    for (const header of absentHeaders) {
      expect(opts.headers[header]).toBeUndefined();
    }
  });

  it.each([
    ["LEVEL_BASIC", "Moderato"],
    ["LEVEL_INTERMEDIATE", "Allegretto"],
    ["LEVEL_ADVANCED", "Allegro"],
    ["LEVEL_STANDARD", "Vivace"],
  ])("maps membership %s to plan %s", async (level, plan) => {
    proxyAwareFetch.mockResolvedValueOnce(
      jsonResponse({
        user: { membership: { level } },
        usage: { limit: "10", used: "1", remaining: "9" },
      }),
    );

    const usage = await getUsageForProvider({ provider: "kimi", accessToken: "t" });

    expect(usage.plan).toBe(plan);
  });

  it("parses Weekly and Ratelimit without absolute remaining on quota rows", async () => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse(ACTIVE_USAGE));

    const usage = await getUsageForProvider({ provider: "kimi", accessToken: "tok" });

    expect(usage.quotas.Weekly.remaining).toBeUndefined();
    expect(usage.quotas.Weekly.remainingPercentage).toBe(65);
    expect(usage.quotas.Ratelimit).toMatchObject({
      used: 20,
      total: 60,
      remainingPercentage: expect.closeTo(66.67, 2),
    });
    expect(usage.quotas.Ratelimit.remaining).toBeUndefined();
  });

  it.each([
    {
      name: "401 unauthenticated asks to re-authorize",
      status: 401,
      body: {
        code: "unauthenticated",
        details: [
          {
            debug: {
              reason: "REASON_INVALID_AUTH_TOKEN",
              localizedMessage: { message: "Invalid auth token" },
            },
          },
        ],
      },
      expected: /expired|re-authorize/i,
      forbidden: /subscribe|permission/i,
    },
    {
      name: "403 REASON_FEATURE_NO_PERMISSION asks to subscribe",
      status: 403,
      body: {
        code: "permission_denied",
        details: [
          {
            type: "common.error.v1.ErrorDetail",
            debug: {
              reason: "REASON_FEATURE_NO_PERMISSION",
              localizedMessage: {
                locale: "en-US",
                message:
                  "You do not have permission to use this feature. Please subscribe to access.",
              },
            },
          },
        ],
      },
      expected: /permission|subscribe/i,
      forbidden: /expired|re-authorize|unauthorized|401/i,
    },
    {
      name: "401 without error details still asks to re-authorize",
      status: 401,
      body: { code: "unauthenticated" },
      expected: /expired|re-authorize/i,
      forbidden: /subscribe|permission/i,
    },
    {
      name: "403 permission_denied without a reason falls back to the subscribe message",
      status: 403,
      body: { code: "permission_denied" },
      expected: /permission|subscribe/i,
      forbidden: /expired|re-authorize|unauthorized|401/i,
    },
    {
      name: "other statuses surface the upstream message",
      status: 502,
      body: { message: "upstream exploded" },
      expected: /API Error 502: upstream exploded/,
      forbidden: /expired|re-authorize|subscribe/i,
    },
  ])("$name", async ({ status, body, expected, forbidden }) => {
    proxyAwareFetch.mockResolvedValueOnce(jsonResponse(body, status));

    const usage = await getUsageForProvider({
      provider: "kimi",
      accessToken: "token",
      providerSpecificData: { deviceId: "stable-device-1" },
    });

    expect(usage.message).toMatch(expected);
    expect(usage.message).not.toMatch(forbidden);
    expect(usage.quotas).toBeUndefined();
  });

  it("returns a tracked-per-request message when the usage limit is missing", async () => {
    proxyAwareFetch.mockResolvedValueOnce(
      jsonResponse({ user: { membership: { level: "LEVEL_BASIC" } }, usage: {} }),
    );

    const usage = await getUsageForProvider({ provider: "kimi", accessToken: "tok" });

    expect(usage.plan).toBe("Moderato");
    expect(usage.message).toMatch(/tracked per request/i);
  });

  it("returns a missing-credentials message when neither token nor key is given", async () => {
    const usage = await getUsageForProvider({ provider: "kimi" });

    expect(usage.message).toMatch(/token|key|credential/i);
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });
});
