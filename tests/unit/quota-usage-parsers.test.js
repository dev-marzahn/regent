import { describe, it, expect, vi, afterEach } from "vite-plus/test";
import * as fc from "fast-check";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import {
  parseQuotaData,
  getRemainingPercentage,
} from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const PROPERTY_RUNS = { numRuns: 40 };

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

afterEach(() => {
  proxyAwareFetch.mockReset();
});

const PASSTHROUGH_CASES = [
  {
    provider: "clinepass",
    quotas: {
      "Session (5h)": {
        used: 15,
        total: 100,
        remainingPercentage: 85,
        resetAt: "2026-11-10T04:13:33.669Z",
      },
      "Weekly (7d)": {
        used: 92,
        total: 100,
        remainingPercentage: 8,
        resetAt: "2026-11-14T02:29:15.672Z",
      },
    },
    expectedRows: [
      { name: "Session (5h)", used: 15, total: 100, remainingPercentage: 85 },
      { name: "Weekly (7d)", used: 92, total: 100, remainingPercentage: 8 },
    ],
  },
  {
    provider: "commandcode",
    quotas: {
      Credits: { used: 56, total: 70, resetAt: "2026-10-01T00:00:00.000Z" },
      "Session (5h)": { used: 2, total: 10, resetAt: "2026-09-16T10:00:00.000Z" },
    },
    expectedRows: [
      { name: "Credits", used: 56, total: 70, resetAt: "2026-10-01T00:00:00.000Z" },
      { name: "Session (5h)", used: 2, total: 10, resetAt: "2026-09-16T10:00:00.000Z" },
    ],
  },
  {
    provider: "cursor",
    quotas: {
      "Plan (USD)": { used: 10, total: 40, remainingPercentage: 75 },
    },
    expectedRows: [{ name: "Plan (USD)", used: 10, total: 40, remainingPercentage: 75 }],
  },
  {
    provider: "deepseek",
    quotas: {
      "Balance (USD)": { used: 0, total: 12.5, remainingPercentage: 100 },
    },
    expectedRows: [
      {
        name: "Balance (USD)",
        total: 12.5,
        remainingPercentage: 100,
        isCreditBalance: true,
        currency: "USD",
      },
    ],
  },
  {
    provider: "synthetic",
    quotas: {
      Subscription: {
        used: 0,
        total: 500,
        remainingPercentage: 100,
        resetAt: "2026-11-11T20:20:15.616Z",
        unlimited: false,
      },
      Weekly: {
        used: 15.77,
        total: 100,
        remainingPercentage: 84.23147714285714,
        resetAt: "2026-11-11T18:29:44.000Z",
        unlimited: false,
      },
    },
    expectedRows: [
      { name: "Subscription", used: 0, total: 500, remainingPercentage: 100, unlimited: false },
      { name: "Weekly", used: 15.77, total: 100, remainingPercentage: 84.23147714285714 },
    ],
  },
  {
    provider: "deeprelay",
    quotas: {
      "Balance ($)": {
        used: 0,
        total: 4.45,
        remainingPercentage: 100,
        resetAt: null,
        unlimited: false,
        unit: "USD",
      },
      "Spend (30d)": {
        used: 3.55,
        total: 0,
        remainingPercentage: 100,
        resetAt: null,
        unlimited: true,
        unit: "USD",
        windowStart: "2026-11-10T00:00:00.000Z",
      },
    },
    expectedRows: [
      { name: "Balance ($)", total: 4.45, unit: "USD", remainingPercentage: 100 },
      {
        name: "Spend (30d)",
        used: 3.55,
        unlimited: true,
        unit: "USD",
        windowStart: "2026-11-10T00:00:00.000Z",
      },
    ],
  },
  {
    provider: "grok-cli",
    quotas: {
      "On-demand": {
        used: 35,
        total: 100,
        remaining: 65,
        remainingPercentage: 65,
        resetAt: "2026-07-15T00:00:00.000Z",
      },
    },
    expectedRows: [
      {
        name: "On-demand",
        used: 35,
        total: 100,
        remainingPercentage: 65,
        resetAt: "2026-07-15T00:00:00.000Z",
      },
    ],
  },
  {
    provider: "groq",
    quotas: {
      Requests: { used: 30, total: 14400, resetAt: "2026-01-01T00:03:00.000Z" },
      Tokens: { used: 3, total: 18000, resetAt: "2026-01-01T00:00:08.000Z" },
    },
    expectedRows: [
      { name: "Requests", used: 30, total: 14400, resetAt: "2026-01-01T00:03:00.000Z" },
      { name: "Tokens", used: 3, total: 18000, resetAt: "2026-01-01T00:00:08.000Z" },
    ],
  },
  {
    provider: "kimi",
    quotas: {
      Weekly: {
        used: 35,
        total: 100,
        remainingPercentage: 65,
        resetAt: "2026-08-01T00:00:00.000Z",
      },
    },
    expectedRows: [
      {
        name: "Weekly",
        used: 35,
        total: 100,
        remainingPercentage: 65,
        resetAt: "2026-08-01T00:00:00.000Z",
      },
    ],
  },
];

describe("parseQuotaData passthrough", () => {
  it.each(PASSTHROUGH_CASES)(
    "forwards $provider quota rows to the dashboard",
    ({ provider, quotas, expectedRows }) => {
      const rows = parseQuotaData(provider, { plan: provider, quotas });

      expect(rows).toHaveLength(expectedRows.length);
      expect(rows).toMatchObject(expectedRows);
      expect(rows.every((row) => row.remaining === undefined)).toBe(true);
    },
  );

  it("renders clinepass remainingPercentage as the dashboard bar value", () => {
    const rows = parseQuotaData("clinepass", {
      quotas: PASSTHROUGH_CASES[0].quotas,
    });

    expect(getRemainingPercentage(rows[0])).toBe(85);
    expect(getRemainingPercentage(rows[1])).toBe(8);
  });

  it.each(["clinepass", "kimi", "groq"])(
    "returns no rows for %s without a quotas map",
    (provider) => {
      expect(parseQuotaData(provider, { plan: "none" })).toEqual([]);
      expect(parseQuotaData(provider, null)).toEqual([]);
    },
  );
});

describe.each(["codebuddy-cn", "codebuddy-intl"])(
  "parseQuotaData(%s) recurring flag",
  (provider) => {
    const quotas = {
      Monthly: { used: 100, total: 1000, resetAt: "2026-11-01T00:00:00Z", recurring: true },
      "Bonus Pack 1": { used: 5, total: 50, resetAt: "2026-10-15T00:00:00Z", recurring: false },
    };

    it("forwards recurring:false for bonus packs and true for refill packs", () => {
      const byName = Object.fromEntries(
        parseQuotaData(provider, { plan: "CodeBuddy", quotas }).map((row) => [row.name, row]),
      );

      expect(byName.Monthly.recurring).toBe(true);
      expect(byName["Bonus Pack 1"].recurring).toBe(false);
    });

    it("defaults recurring to true when the flag is absent", () => {
      const rows = parseQuotaData(provider, {
        quotas: { Monthly: { used: 0, total: 100, resetAt: null } },
      });

      expect(rows[0].recurring).toBe(true);
    });
  },
);

describe("codebuddy CN/Intl parity", () => {
  it("returns identical rows for the same payload", () => {
    const quotas = {
      Monthly: { used: 100, total: 1000, resetAt: "2026-11-01T00:00:00Z", recurring: true },
      "Bonus Pack 1": { used: 5, total: 50, resetAt: "2026-10-15T00:00:00Z", recurring: false },
    };

    expect(parseQuotaData("codebuddy-intl", { quotas })).toEqual(
      parseQuotaData("codebuddy-cn", { quotas }),
    );
  });
});

describe("quota usage properties", () => {
  it("maps deeprelay balance cents to dollars", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 100_000_000 }), async (cents) => {
        proxyAwareFetch.mockImplementation(async (url) =>
          String(url).includes("/billing/balance")
            ? jsonResponse({ balance_cents: cents })
            : jsonResponse({ data: [] }),
        );

        const usage = await getUsageForProvider({ provider: "deeprelay", apiKey: "k" });

        expect(usage.quotas["Balance ($)"].total).toBeCloseTo(cents / 100, 8);
        expect(usage.quotas["Balance ($)"].remainingPercentage).toBe(cents > 0 ? 100 : 0);
      }),
      PROPERTY_RUNS,
    );
  });

  it("derives synthetic remainingPercentage from limit and used requests", async () => {
    const limitAndUsed = fc
      .integer({ min: 1, max: 1_000_000 })
      .chain((limit) =>
        fc.record({ limit: fc.constant(limit), used: fc.integer({ min: 0, max: limit }) }),
      );

    await fc.assert(
      fc.asyncProperty(limitAndUsed, async ({ limit, used }) => {
        proxyAwareFetch.mockImplementation(async () =>
          jsonResponse({
            subscription: { limit, requests: used, renewsAt: "2026-11-11T20:20:15.616Z" },
          }),
        );

        const usage = await getUsageForProvider({ provider: "synthetic", apiKey: "k" });
        const row = usage.quotas.Subscription;

        expect(row.used).toBe(used);
        expect(row.total).toBe(limit);
        expect(
          Math.abs(row.remainingPercentage - ((limit - used) / limit) * 100),
        ).toBeLessThanOrEqual(0.5);
        expect(row.remainingPercentage).toBeGreaterThanOrEqual(0);
        expect(row.remainingPercentage).toBeLessThanOrEqual(100);
      }),
      PROPERTY_RUNS,
    );
  });

  it("turns clinepass percentUsed into remaining = 100 - used", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.double({ min: 0, max: 100, noNaN: true, noDefaultInfinity: true }),
        async (percentUsed) => {
          proxyAwareFetch.mockImplementation(async () =>
            jsonResponse({
              success: true,
              data: { limits: [{ type: "weekly", percentUsed, resetsAt: "2026-11-14T02:29:15Z" }] },
            }),
          );

          const usage = await getUsageForProvider({ provider: "clinepass", apiKey: "clp_k" });
          const row = usage.quotas["Weekly (7d)"];

          expect(row.used).toBeCloseTo(percentUsed, 10);
          expect(row.total).toBe(100);
          expect(row.remainingPercentage).toBeCloseTo(100 - percentUsed, 10);
          expect(row.used + row.remainingPercentage).toBeCloseTo(100, 10);

          const [parsed] = parseQuotaData("clinepass", usage);
          expect(getRemainingPercentage(parsed)).toBe(Math.round(100 - percentUsed));
        },
      ),
      PROPERTY_RUNS,
    );
  });

  it("resolves groq reset durations to a future ISO timestamp", async () => {
    const duration = fc.record({
      hours: fc.integer({ min: 0, max: 23 }),
      minutes: fc.integer({ min: 0, max: 59 }),
      seconds: fc.integer({ min: 1, max: 59 }),
      millis: fc.integer({ min: 0, max: 999 }),
    });

    await fc.assert(
      fc.asyncProperty(duration, async ({ hours, minutes, seconds, millis }) => {
        const resetHeader = `${hours}h${minutes}m${seconds}s${millis}ms`;
        const expectedMs = ((hours * 60 + minutes) * 60 + seconds) * 1000 + millis;
        proxyAwareFetch.mockImplementation(
          async () =>
            new Response(JSON.stringify({ data: [] }), {
              status: 200,
              headers: {
                "x-ratelimit-limit-requests": "100",
                "x-ratelimit-remaining-requests": "90",
                "x-ratelimit-reset-requests": resetHeader,
              },
            }),
        );

        const before = Date.now();
        const usage = await getUsageForProvider({ provider: "groq", apiKey: "gsk_k" });
        const after = Date.now();
        const resetAtMs = Date.parse(usage.quotas.Requests.resetAt);

        expect(new Date(resetAtMs).toISOString()).toBe(usage.quotas.Requests.resetAt);
        expect(resetAtMs).toBeGreaterThan(before);
        expect(resetAtMs).toBeGreaterThanOrEqual(before + expectedMs);
        expect(resetAtMs).toBeLessThanOrEqual(after + expectedMs);
      }),
      PROPERTY_RUNS,
    );
  });
});
