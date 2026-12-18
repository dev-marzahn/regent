import * as fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import {
  _clearWeeklyCache,
  fetchAntigravityWeeklyQuota,
  parseWeeklyQuotaSummary,
} from "../../open-sse/services/usage/antigravity-weekly.js";
import { getAntigravityUsage } from "../../open-sse/services/usage/google.js";

const GEMINI_GROUP = {
  displayName: "Gemini Models",
  buckets: [
    {
      bucketId: "gemini-weekly-bucket",
      displayName: "Weekly Limit",
      remainingFraction: 0.75,
      resetTime: "2026-09-15T00:00:00Z",
    },
    {
      bucketId: "gemini-daily-bucket",
      displayName: "Daily Limit",
      remainingFraction: 0.9,
      resetTime: "2026-09-09T00:00:00Z",
    },
  ],
};

const CLAUDE_GPT_GROUP = {
  displayName: "Claude and GPT models",
  buckets: [
    {
      bucketId: "claude-gpt-weekly",
      displayName: "Weekly Quota",
      remainingFraction: 0.5,
      resetTime: "2026-09-14T00:00:00Z",
    },
  ],
};

const GEMINI_ARGON_GROUP = {
  displayName: "Gemini 4 Argon",
  buckets: [
    {
      bucketId: "gemini-argon-wtu-weekly",
      displayName: "Gemini 4 Argon Weekly Limit",
      window: "weekly",
      remainingFraction: 0.43,
      resetTime: "2026-09-10T08:17:00Z",
    },
  ],
};

const FULL_RESPONSE = { groups: [GEMINI_GROUP, CLAUDE_GPT_GROUP, GEMINI_ARGON_GROUP] };
const NESTED_RESPONSE = { quotaSummary: FULL_RESPONSE };

describe("parseWeeklyQuotaSummary", () => {
  it("extracts Gemini, Claude & GPT, and Gemini 4 Argon quotas from top-level groups", () => {
    const result = parseWeeklyQuotaSummary(FULL_RESPONSE);

    expect(result.gemini_weekly).toMatchObject({
      used: 250,
      total: 1000,
      remainingPercentage: 75,
      displayName: "Gemini (Weekly)",
      unlimited: false,
      resetAt: "2026-09-15T00:00:00.000Z",
    });
    expect(result.gemini_session).toMatchObject({
      used: 100,
      total: 1000,
      remainingPercentage: 90,
      displayName: "Gemini (5h)",
      unlimited: false,
      resetAt: "2026-09-09T00:00:00.000Z",
    });
    expect(result.claude_gpt_weekly).toMatchObject({
      used: 500,
      total: 1000,
      remainingPercentage: 50,
      displayName: "Claude & GPT (Weekly)",
      unlimited: false,
      resetAt: "2026-09-14T00:00:00.000Z",
    });
    expect(result.gemini_argon_weekly).toMatchObject({
      used: 570,
      total: 1000,
      remainingPercentage: 43,
      displayName: "Gemini 4 Argon (Weekly)",
      unlimited: false,
      resetAt: "2026-09-10T08:17:00.000Z",
    });
  });

  it("extracts the same family quotas from nested quotaSummary.groups", () => {
    expect(parseWeeklyQuotaSummary(NESTED_RESPONSE)).toEqual(
      parseWeeklyQuotaSummary(FULL_RESPONSE),
    );
  });

  it("keeps disabled 5h session buckets at 0% and takes the first matching bucket per window", () => {
    const result = parseWeeklyQuotaSummary({
      groups: [
        null,
        {
          displayName: "Gemini Models",
          buckets: [
            null,
            {
              bucketId: "gemini-5h-first",
              displayName: "Five Hour Limit",
              window: "5h",
              disabled: true,
              remainingFraction: 0.8,
              resetTime: "2026-09-13T12:00:00Z",
            },
            {
              bucketId: "gemini-5h-second",
              displayName: "Five Hour Limit",
              window: "5h",
              remainingFraction: 0.9,
              resetTime: "2026-09-13T15:00:00Z",
            },
          ],
        },
      ],
    });
    expect(result.gemini_session).toMatchObject({
      used: 1000,
      total: 1000,
      remainingPercentage: 0,
      resetAt: "2026-09-13T12:00:00.000Z",
    });
  });

  it.each([
    ["null", null],
    ["undefined", undefined],
    ["string", "string"],
    ["empty object", {}],
    ["non-array groups", { groups: "not-array" }],
    ["empty quotaSummary", { quotaSummary: {} }],
    ["group without buckets", { groups: [{ displayName: "Gemini Models" }] }],
    [
      "unrecognized window bucket",
      {
        groups: [
          {
            displayName: "Gemini Models",
            buckets: [
              {
                bucketId: "gemini-monthly-bucket",
                displayName: "Monthly Limit",
                remainingFraction: 0.9,
                resetTime: "2026-09-09T00:00:00Z",
              },
            ],
          },
        ],
      },
    ],
    [
      "disabled bucket",
      {
        groups: [
          {
            displayName: "Gemini Models",
            buckets: [
              {
                bucketId: "gemini-weekly-bucket",
                displayName: "Weekly Limit",
                remainingFraction: 0.75,
                resetTime: "2026-09-15T00:00:00Z",
                disabled: true,
              },
            ],
          },
        ],
      },
    ],
    [
      "non-finite remainingFraction",
      {
        groups: [
          {
            displayName: "Gemini Models",
            buckets: [
              {
                bucketId: "weekly-bucket",
                displayName: "Weekly",
                remainingFraction: "not-a-number",
              },
            ],
          },
        ],
      },
    ],
    [
      "unknown provider family",
      {
        groups: [
          {
            displayName: "Unknown AI Provider",
            buckets: [
              {
                bucketId: "weekly-bucket",
                displayName: "Weekly",
                remainingFraction: 0.5,
              },
            ],
          },
        ],
      },
    ],
  ])("returns empty object for %s", (_label, input) => {
    expect(parseWeeklyQuotaSummary(input)).toEqual({});
  });
});

describe("fetchAntigravityWeeklyQuota", () => {
  beforeEach(() => {
    proxyAwareFetch.mockReset();
    _clearWeeklyCache();
  });

  it("fetches and returns parsed weekly quota on success", async () => {
    proxyAwareFetch.mockResolvedValue({
      ok: true,
      json: async () => FULL_RESPONSE,
    });

    const result = await fetchAntigravityWeeklyQuota("token", "project-1");
    expect(result.gemini_weekly).toBeDefined();
    expect(result.claude_gpt_weekly).toBeDefined();
  });

  it("returns empty object on any non-2xx HTTP error status", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 400, max: 599 }), async (status) => {
        proxyAwareFetch.mockReset();
        _clearWeeklyCache();
        proxyAwareFetch.mockResolvedValue({ ok: false, status });
        expect(await fetchAntigravityWeeklyQuota("token", "project-1")).toEqual({});
      }),
      { numRuns: 20 },
    );
  });

  it("returns empty object on network error", async () => {
    proxyAwareFetch.mockRejectedValueOnce(new Error("network timeout"));
    expect(await fetchAntigravityWeeklyQuota("token-net", "project-1")).toEqual({});
  });

  it("returns empty object on malformed JSON", async () => {
    proxyAwareFetch.mockResolvedValueOnce({
      ok: true,
      json: async () => {
        throw new SyntaxError("Unexpected token");
      },
    });
    expect(await fetchAntigravityWeeklyQuota("token-json", "project-1")).toEqual({});
  });

  it("deduplicates concurrent requests and caches within TTL", async () => {
    let resolveResponse;
    proxyAwareFetch.mockReturnValueOnce(
      new Promise((resolve) => {
        resolveResponse = resolve;
      }),
    );

    const p1 = fetchAntigravityWeeklyQuota("token", "project-1");
    const p2 = fetchAntigravityWeeklyQuota("token", "project-1");
    resolveResponse({ ok: true, json: async () => FULL_RESPONSE });

    const [r1, r2] = await Promise.all([p1, p2]);
    expect(r1).toEqual(r2);
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);

    const cached = await fetchAntigravityWeeklyQuota("token", "project-1");
    expect(cached.gemini_weekly).toBeDefined();
    expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it("sends official Antigravity headers and project payload", async () => {
    proxyAwareFetch.mockResolvedValue({
      ok: true,
      json: async () => ({ groups: [] }),
    });

    await fetchAntigravityWeeklyQuota("token", "project-1");

    expect(proxyAwareFetch).toHaveBeenCalledWith(
      "https://daily-cloudcode-pa.googleapis.com/v1internal:retrieveUserQuotaSummary",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          Authorization: "Bearer token",
          "User-Agent": "antigravity/hub/2.33.0 darwin/arm64",
          "Content-Type": "application/json",
          "X-Client-Name": "antigravity",
        }),
        body: JSON.stringify({ project: "project-1" }),
      }),
      expect.any(Object),
    );
  });
});

describe("weekly quota isolation from per-model quota", () => {
  beforeEach(() => {
    proxyAwareFetch.mockReset();
    _clearWeeklyCache();
  });

  it("keeps per-model quotas when the weekly RPC fails", async () => {
    proxyAwareFetch.mockImplementation(async (url) => {
      if (url.includes(":loadCodeAssist")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            cloudaicompanionProject: "p1",
            currentTier: { name: "Pro" },
            paidTier: { id: "g1-pro-tier", name: "Google AI Pro" },
          }),
        };
      }
      if (url.includes(":fetchAvailableModels")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: {
              "gemini-3.8-flash-high": {
                displayName: "Gemini 3.8 Flash (High)",
                quotaInfo: { remainingFraction: 0.85, resetTime: "2026-09-15T00:00:00Z" },
              },
            },
          }),
        };
      }
      if (url.includes(":retrieveUserQuotaSummary")) {
        throw new Error("weekly endpoint unavailable");
      }
      return { ok: false, status: 404 };
    });

    const result = await getAntigravityUsage("token", {});
    expect(result.quotas["gemini-3.8-flash-high"]).toMatchObject({
      used: 150,
      total: 1000,
      remainingPercentage: 85,
    });
    expect(result.quotas.gemini_weekly).toBeUndefined();
    expect(result.quotas.claude_gpt_weekly).toBeUndefined();
    expect(result.message).toBeUndefined();
  });

  it("shows only weekly quotas for free-tier accounts", async () => {
    proxyAwareFetch.mockImplementation(async (url) => {
      if (url.includes(":loadCodeAssist")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            cloudaicompanionProject: "p1",
            currentTier: { name: "Starter" },
            paidTier: { id: "free-tier", name: "Antigravity Starter Quota" },
          }),
        };
      }
      if (url.includes(":fetchAvailableModels")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: {
              "gemini-3.8-flash-high": {
                displayName: "Gemini 3.8 Flash (High)",
                quotaInfo: { remainingFraction: 1, resetTime: "2026-09-15T00:00:00Z" },
              },
              "claude-sonnet-4-6": {
                displayName: "Claude Sonnet 4.6",
                quotaInfo: { resetTime: "2026-09-13T12:00:00Z" },
              },
            },
          }),
        };
      }
      if (url.includes(":retrieveUserQuotaSummary")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            groups: [
              {
                displayName: "Gemini Models",
                buckets: [
                  {
                    bucketId: "gemini-weekly",
                    displayName: "Weekly Limit Remaining",
                    remainingFraction: 1,
                    resetTime: "2026-09-15T00:00:00Z",
                  },
                ],
              },
              {
                displayName: "Claude and GPT models",
                buckets: [
                  {
                    bucketId: "3p-weekly",
                    displayName: "Weekly Limit Remaining",
                    remainingFraction: 0,
                    resetTime: "2026-09-13T12:00:00Z",
                  },
                ],
              },
            ],
          }),
        };
      }
      return { ok: false, status: 404 };
    });

    const result = await getAntigravityUsage("token", {});
    expect(result.quotas["gemini-3.8-flash-high"]).toBeUndefined();
    expect(result.quotas["claude-sonnet-4-6"]).toBeUndefined();
    expect(result.quotas.gemini_weekly).toMatchObject({
      used: 0,
      total: 1000,
      remainingPercentage: 100,
    });
    expect(result.quotas.claude_gpt_weekly).toMatchObject({
      used: 1000,
      total: 1000,
      remainingPercentage: 0,
    });
  });

  it("reconciles 5h session quota to 0% when paid-tier family models are exhausted without clobbering weekly quota", async () => {
    proxyAwareFetch.mockImplementation(async (url) => {
      if (url.includes(":loadCodeAssist")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            cloudaicompanionProject: "p1",
            currentTier: { name: "Pro" },
            paidTier: { id: "g1-pro-tier", name: "Google AI Pro" },
          }),
        };
      }
      if (url.includes(":fetchAvailableModels")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            models: {
              "gemini-3.8-flash-high": {
                displayName: "Gemini 3.8 Flash (High)",
                quotaInfo: { resetTime: "2026-09-13T12:00:00Z" },
              },
            },
          }),
        };
      }
      if (url.includes(":retrieveUserQuotaSummary")) {
        return {
          ok: true,
          status: 200,
          json: async () => ({
            groups: [
              {
                displayName: "Gemini Models",
                buckets: [
                  {
                    bucketId: "gemini-weekly",
                    displayName: "Weekly Limit Remaining",
                    window: "weekly",
                    remainingFraction: 0.75,
                    resetTime: "2026-09-15T00:00:00Z",
                  },
                  {
                    bucketId: "gemini-5h",
                    displayName: "Five Hour Limit Remaining",
                    window: "5h",
                    remainingFraction: 1,
                    resetTime: "2026-09-13T11:00:00Z",
                  },
                ],
              },
            ],
          }),
        };
      }
      return { ok: true, status: 200, json: async () => ({}) };
    });

    const result = await getAntigravityUsage("token-exhausted", null);
    expect(result.quotas["gemini-3.8-flash-high"].remainingPercentage).toBe(0);
    expect(result.quotas.gemini_session).toMatchObject({
      used: 1000,
      total: 1000,
      remainingPercentage: 0,
      resetAt: "2026-09-13T12:00:00.000Z",
    });
    expect(result.quotas.gemini_weekly).toMatchObject({
      used: 250,
      total: 1000,
      remainingPercentage: 75,
      resetAt: "2026-09-15T00:00:00.000Z",
    });
  });
});
