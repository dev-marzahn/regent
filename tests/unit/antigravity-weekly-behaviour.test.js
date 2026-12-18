import { describe, it, expect } from "vite-plus/test";
import { parseQuotaData } from "@/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const entry = (displayName, used, resetAt, remainingPercentage) => ({
  displayName,
  used,
  total: 1000,
  resetAt,
  remainingPercentage,
});

const namesOf = (quotas) => quotas.map((q) => q.name);
const keysOf = (quotas) => quotas.map((q) => q.modelKey);

describe("Antigravity dashboard normalization with weekly quotas", () => {
  it("surfaces weekly rows with names, stable keys and quota values, and keeps them out of the other models", () => {
    const data = {
      quotas: {
        "gemini-pro-agent": entry("Gemini 3.1 Pro (High)", 200, "2026-09-08T00:00:00Z", 80),
        "claude-opus-4-6-thinking": entry(
          "Claude Opus 4.6 (Thinking)",
          100,
          "2026-09-08T00:00:00Z",
          90,
        ),
        "gemini-4-argon-high": entry("Gemini 4 Argon (High)", 570, "2026-11-04T20:20:52.000Z", 43),
        gemini_weekly: entry("Gemini (Weekly)", 250, "2026-09-15T00:00:00Z", 75),
        claude_gpt_weekly: entry("Claude & GPT (Weekly)", 500, "2026-09-14T00:00:00Z", 50),
        gemini_argon_weekly: entry("Gemini 4 Argon (Weekly)", 570, "2026-11-04T20:20:52.000Z", 43),
      },
    };

    const quotas = parseQuotaData("antigravity", data);

    expect(namesOf(quotas)).toEqual([
      "Gemini (Flash / Pro)",
      "Claude (Sonnet / Opus)",
      "Gemini (Weekly)",
      "Gemini 4 Argon (Weekly)",
      "Claude & GPT (Weekly)",
    ]);
    expect(keysOf(quotas)).toEqual(
      expect.arrayContaining(["gemini_weekly", "claude_gpt_weekly", "gemini_argon_weekly"]),
    );
    expect(keysOf(quotas)).not.toContain("gemini_argon");

    const weeklyRows = quotas.filter((q) => q.modelKey.endsWith("_weekly"));
    expect(weeklyRows).toHaveLength(3);
    for (const row of weeklyRows) expect(row.name).toMatch(/Weekly/);

    const byKey = Object.fromEntries(quotas.map((q) => [q.modelKey, q]));
    expect(byKey.gemini_weekly).toMatchObject({
      used: 250,
      total: 1000,
      remainingPercentage: 75,
      resetAt: "2026-09-15T00:00:00Z",
    });
    expect(byKey.claude_gpt_weekly).toMatchObject({
      used: 500,
      total: 1000,
      remainingPercentage: 50,
      resetAt: "2026-09-14T00:00:00Z",
    });
    expect(byKey.gemini_argon_weekly).toMatchObject({
      name: "Gemini 4 Argon (Weekly)",
      used: 570,
      total: 1000,
      remainingPercentage: 43,
      resetAt: "2026-11-04T20:20:52.000Z",
    });
  });

  it("orders session rows before weekly rows and keeps unused rows at zero", () => {
    const quotas = parseQuotaData("antigravity", {
      quotas: {
        gemini_session: entry("Gemini (5h)", 0, "2026-09-08T05:00:00Z", 100),
        gemini_weekly: entry("Gemini (Weekly)", 0, "2026-09-15T00:00:00Z", 100),
        claude_gpt_session: entry("Claude & GPT (5h)", 0, "2026-09-08T05:00:00Z", 100),
        claude_gpt_weekly: entry("Claude & GPT (Weekly)", 0, "2026-09-14T00:00:00Z", 100),
        "gemini-3.1-flash-image": entry("Gemini 3.1 Flash Image", 0, "2026-09-08T05:00:00Z", 100),
      },
    });
    const keys = keysOf(quotas);

    expect(keys.indexOf("gemini_session")).toBeLessThan(keys.indexOf("gemini_weekly"));
    expect(keys.indexOf("claude_gpt_session")).toBeLessThan(keys.indexOf("claude_gpt_weekly"));
    expect(keys).toContain("gemini-3.1-flash-image");
    expect(quotas).toHaveLength(5);
    for (const row of quotas) expect(row.used).toBe(0);
  });

  it("excludes redundant duplicates when individual models mirror weekly reset and summary is present", () => {
    const quotas = parseQuotaData("antigravity", {
      quotas: {
        "gemini-3.8-flash-high": entry("Gemini 3.8 Flash (High)", 1000, "2026-09-23T06:00:17Z", 0),
        "claude-sonnet-4-6": entry("Claude 3.7 Sonnet", 1000, "2026-09-20T19:00:21Z", 0),
        "gpt-oss-120b-medium": entry("GPT-OSS 120B (Medium)", 1000, "2026-09-20T19:00:21Z", 0),
        "gemini-3.1-flash-image": entry("Gemini 3.1 Flash Image", 1000, "2026-09-23T06:00:17Z", 0),
        gemini_weekly: entry("Gemini (Weekly)", 1000, "2026-09-23T06:00:17Z", 0),
        claude_gpt_weekly: entry("Claude & GPT (Weekly)", 807, "2026-09-24T18:09:46Z", 19.3),
        claude_gpt_session: entry("Claude & GPT (5h)", 1000, "2026-09-20T19:00:21Z", 0),
      },
    });
    const names = namesOf(quotas);

    expect(names).toEqual(
      expect.arrayContaining([
        "Claude & GPT (5h)",
        "Claude & GPT (Weekly)",
        "Gemini (Weekly)",
        "Gemini 3.1 Flash Image",
      ]),
    );
    expect(names).not.toContain("Gemini (Flash / Pro)");
    expect(names).not.toContain("Claude (Sonnet / Opus)");
    expect(names).not.toContain("GPT-OSS 120B (Medium)");
    expect(quotas).toHaveLength(4);
  });

  it("works with no weekly keys present (backward compat)", () => {
    const quotas = parseQuotaData("antigravity", {
      quotas: {
        "gemini-pro-agent": {
          displayName: "Gemini 3.1 Pro (High)",
          used: 200,
          total: 1000,
          remainingPercentage: 80,
        },
      },
    });
    expect(quotas).toHaveLength(1);
    expect(quotas[0].name).toBe("Gemini (Flash / Pro)");
  });

  it("falls back to per-model Gemini 4 Argon quota when summary endpoint is unavailable", () => {
    const quotas = parseQuotaData("antigravity", {
      quotas: {
        "gemini-4-argon-high": entry("Gemini 4 Argon (High)", 570, "2026-11-04T20:20:52.000Z", 43),
        "gemini-3.8-flash-high": entry(
          "Gemini 3.8 Flash (High)",
          0,
          "2026-11-04T17:23:23.000Z",
          100,
        ),
      },
    });

    expect(keysOf(quotas)).toEqual(["gemini_argon", "gemini"]);
    expect(quotas[0]).toMatchObject({ name: "Gemini 4 Argon", remainingPercentage: 43 });
    expect(quotas[1]).toMatchObject({ name: "Gemini (Flash / Pro)", remainingPercentage: 100 });
  });
});
