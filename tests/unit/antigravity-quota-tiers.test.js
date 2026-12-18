import * as fc from "fast-check";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { proxyAwareFetch } = vi.hoisted(() => ({
  proxyAwareFetch: vi.fn(),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch,
}));

import { _clearWeeklyCache } from "../../open-sse/services/usage/antigravity-weekly.js";
import { getAntigravityUsage } from "../../open-sse/services/usage/google.js";

function mockModelsResponse(models) {
  proxyAwareFetch.mockImplementation(async (url) => ({
    ok: true,
    status: 200,
    json: async () => {
      if (url.includes(":loadCodeAssist")) {
        return {
          cloudaicompanionProject: "project-1",
          currentTier: { name: "Pro" },
          paidTier: { id: "g1-pro-tier", name: "Google AI Pro" },
        };
      }
      if (url.includes(":retrieveUserQuotaSummary")) {
        return { groups: [] };
      }
      return { models };
    },
    text: async () => "{}",
  }));
}

describe("Antigravity Gemini 3.6–3.8 Flash tier quotas", () => {
  beforeEach(() => {
    proxyAwareFetch.mockReset();
    _clearWeeklyCache();
  });

  it("reports quota usage and remaining percentage for every Gemini 3.6–3.8 Flash tier", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom("3.6", "3.7", "3.8"),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        fc.integer({ min: 0, max: 100 }),
        async (version, highPct, mediumPct, lowPct) => {
          proxyAwareFetch.mockReset();
          _clearWeeklyCache();
          const highKey = `gemini-${version}-flash-high`;
          const mediumKey = `gemini-${version}-flash-medium`;
          const lowKey = `gemini-${version}-flash-low`;
          mockModelsResponse({
            [highKey]: {
              displayName: `Gemini ${version} Flash (High)`,
              quotaInfo: { remainingFraction: highPct / 100, resetTime: "2026-08-25T12:00:00Z" },
            },
            [mediumKey]: {
              displayName: `Gemini ${version} Flash (Medium)`,
              quotaInfo: { remainingFraction: mediumPct / 100, resetTime: "2026-08-25T12:00:00Z" },
            },
            [lowKey]: {
              displayName: `Gemini ${version} Flash (Low)`,
              quotaInfo: { remainingFraction: lowPct / 100, resetTime: "2026-08-25T12:00:00Z" },
            },
            "gemini-3.5-flash-low": {
              displayName: "Gemini 3.5 Flash (Low)",
              quotaInfo: { remainingFraction: 0.9, resetTime: "2026-08-25T12:00:00Z" },
            },
            "internal-model": {
              displayName: "Internal",
              isInternal: true,
              quotaInfo: { remainingFraction: 0.5 },
            },
          });

          const usage = await getAntigravityUsage(`token-${version}-${highPct}`, {});

          expect(Object.keys(usage.quotas)).toEqual([highKey, mediumKey, lowKey]);
          expect(usage.quotas[highKey]).toMatchObject({
            total: 1000,
            used: (100 - highPct) * 10,
            displayName: `Gemini ${version} Flash (High)`,
          });
          expect(usage.quotas[highKey].remainingPercentage).toBeCloseTo(highPct, 6);
          expect(usage.quotas[mediumKey]).toMatchObject({
            total: 1000,
            used: (100 - mediumPct) * 10,
          });
          expect(usage.quotas[mediumKey].remainingPercentage).toBeCloseTo(mediumPct, 6);
          expect(usage.quotas[lowKey]).toMatchObject({
            total: 1000,
            used: (100 - lowPct) * 10,
          });
          expect(usage.quotas[lowKey].remainingPercentage).toBeCloseTo(lowPct, 6);
        },
      ),
      { numRuns: 15 },
    );
  });
});
