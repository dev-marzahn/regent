import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { getMiniMaxCodeUsage } from "../../open-sse/services/minimaxCodeUsage.js";
import { FILTERS } from "../../src/app/api/providers/suggested-models/filters.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

describe("minimax-code usage handler", () => {
  const originalFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("signs mcode requests, reads membership credits, and maps interval, weekly, depleted, and model-specific windows", async () => {
    const nowSec = Math.floor(Date.now() / 1000);
    const seenRequests = [];
    globalThis.fetch = vi.fn(async (url, init) => {
      const u = String(url);
      seenRequests.push({ url: u, init });
      if (u.includes("get_user_extra_info")) {
        return new Response(
          JSON.stringify({
            workspaces: [
              {
                workspace_type: 0,
                workspace_id: 7,
                has_token_plan: true,
                token_plan_tier: "pro",
                token_plan_expires_at: 1790000000,
                op_group_id: "g-1",
                op_credit_summary: { total_remaining_amount: "1234.5" },
              },
            ],
          }),
          { status: 200 },
        );
      }
      if (u.includes("get_membership_info")) {
        return new Response(
          JSON.stringify({
            data: {
              has_token_plan: true,
              token_plan_tier: "pro",
              token_plan_expires_at: 1790000000,
              op_group_id: "g-1",
              op_credit_summary: { total_remaining_amount: "1234.5" },
            },
          }),
          { status: 200 },
        );
      }
      if (u.includes("coding_plan/remains")) {
        return new Response(
          JSON.stringify({
            model_remains: [
              {
                model_name: "general",
                current_interval_remaining_percent: 50,
                current_interval_status: 1,
                start_time: nowSec,
                end_time: nowSec + 5 * 3600,
                current_weekly_remaining_percent: 80,
                current_weekly_status: 1,
                weekly_start_time: nowSec,
                weekly_end_time: nowSec + 7 * 24 * 3600,
              },
              {
                model_name: "minimax-m3.1",
                current_interval_remaining_percent: 25,
                current_interval_status: 1,
                current_weekly_status: 3,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const out = await getMiniMaxCodeUsage({
      provider: "minimax-code",
      accessToken: "tok",
      providerSpecificData: { realUserID: "123" },
    });

    const membershipCall = seenRequests.find((r) => r.url.includes("get_membership_info"));
    expect(membershipCall).toBeDefined();
    expect(membershipCall.init.method).toBe("POST");
    const parsedUrl = new URL(membershipCall.url);
    expect(parsedUrl.origin + parsedUrl.pathname).toBe(
      "https://agent.minimaxi.com/matrix/api/v1/commerce/get_membership_info",
    );
    expect(parsedUrl.searchParams.get("device_platform")).toBe("mcode");
    expect(parsedUrl.searchParams.get("app_id")).toBe("3001");
    expect(parsedUrl.searchParams.get("user_id")).toBe("123");
    expect(parsedUrl.searchParams.get("timezone_offset")).toMatch(/^-?\d+$/);
    expect(membershipCall.init.headers["x-signature"]).toMatch(/^[0-9a-f]{32}$/);
    expect(membershipCall.init.headers.Authorization).toBe("Bearer tok");

    expect(out.plan).toBe("M Plan pro");
    expect(out.user).toBe("123");
    expect(out.quotas.Credits.isCreditBalance).toBe(true);
    expect(out.quotas.Credits.total).toBe(1234.5);
    const windowRows = Object.values(out.quotas).filter((r) => !r.isCreditBalance);
    expect(windowRows).toHaveLength(3);
    const fiveHour = windowRows.find((r) => (r.name || "").includes("5 hours"));
    const sevenDay = windowRows.find((r) => (r.name || "").includes("7 days"));
    const modelWindow = windowRows.find((r) => (r.name || "").startsWith("Minimax-m3.1"));
    expect(fiveHour).toMatchObject({ total: 100, remaining: 50, remainingPercentage: 50 });
    expect(new Date(fiveHour.resetAt).getTime()).toBeGreaterThan(nowSec * 1000);
    expect(sevenDay).toMatchObject({ total: 100, remaining: 80, remainingPercentage: 80 });
    expect(new Date(sevenDay.resetAt).getTime()).toBeGreaterThan(nowSec * 1000);
    expect(modelWindow).toMatchObject({ total: 100, remaining: 25, remainingPercentage: 25 });
  });

  it("degrades missing user id to 0 and marks depleted windows at 0%", async () => {
    const seenUrls = [];
    globalThis.fetch = vi.fn(async (url) => {
      const u = String(url);
      seenUrls.push(u);
      if (u.includes("/v1/api/user/info")) {
        return new Response(JSON.stringify({ data: { userInfo: { realUserID: "77" } } }), {
          status: 200,
        });
      }
      if (u.includes("get_user_extra_info")) {
        return new Response(
          JSON.stringify({
            workspaces: [{ workspace_type: 0, workspace_id: 7, has_token_plan: true }],
          }),
          { status: 200 },
        );
      }
      if (u.includes("get_membership_info")) {
        return new Response(
          JSON.stringify({
            data: { has_token_plan: true, token_plan_tier: "starter", op_group_id: "g-1" },
          }),
          { status: 200 },
        );
      }
      if (u.includes("coding_plan/remains")) {
        return new Response(
          JSON.stringify({
            model_remains: [
              {
                model_name: "general",
                current_interval_status: 2,
                current_interval_remaining_percent: 0,
                current_weekly_status: 3,
              },
            ],
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    });

    const out = await getMiniMaxCodeUsage({
      provider: "minimax-code",
      accessToken: "tok",
      providerSpecificData: {},
    });
    const firstUrl = new URL(seenUrls[0]);
    expect(firstUrl.searchParams.get("user_id")).toBe("0");
    expect(Object.values(out.quotas).find((r) => r.name === "Allowance").remaining).toBe(0);
  });

  it("reports a refused sign-in as an auth-expired message", async () => {
    globalThis.fetch = vi.fn(async () => new Response("denied", { status: 401 }));
    const out = await getMiniMaxCodeUsage({
      provider: "minimax-code",
      accessToken: "dead",
      providerSpecificData: { realUserID: "123" },
    });
    expect(out.message).toContain("unauthorized");
  });
});

describe("minimax-code suggested-models filter", () => {
  it("parses the mavis live catalog shape", () => {
    const rows = FILTERS["minimax-code"]([
      {
        providers: [
          {
            providerId: "minimax",
            config: {
              model_order: ["MiniMax-M3"],
              models: {
                "MiniMax-M3.1-Flash-Preview": {
                  name: "M3.1 Flash",
                  limit: { context: 512000, output: 128000 },
                },
                "MiniMax-M3": { name: "MiniMax M3", limit: { context: 512000, output: 128000 } },
                bad: null,
              },
            },
          },
        ],
      },
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0].id).toBe("MiniMax-M3.1-Flash-Preview");
    expect(rows[0].contextLength).toBe(512000);
    expect(rows.map((r) => r.id)).toContain("MiniMax-M3");
  });

  it("returns nothing for a malformed payload", () => {
    expect(FILTERS["minimax-code"]([{ providers: [] }])).toEqual([]);
    expect(FILTERS["minimax-code"]([])).toEqual([]);
  });
});

describe("dashboard parseQuotaData minimax case", () => {
  it("passes balance and window rows through", () => {
    const rows = parseQuotaData("minimax-code", {
      quotas: {
        Credits: { used: 0, total: 1234.5, isCreditBalance: true, currency: "credits" },
        "General · 5 hours": {
          used: 50,
          total: 100,
          remaining: 50,
          remainingPercentage: 50,
          resetAt: "2026-10-06T20:00:00Z",
        },
      },
    });
    expect(rows).toHaveLength(2);
    expect(rows[0].isCreditBalance).toBe(true);
    expect(rows[0].currency).toBe("credits");
    expect(rows[1].remaining).toBe(50);
  });
});
