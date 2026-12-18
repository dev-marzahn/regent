import { describe, it, expect, vi, beforeEach } from "vite-plus/test";

vi.mock("../../open-sse/shared/zedAuth.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    fetchZedAuthenticatedUser: vi.fn(),
  };
});

import { fetchZedAuthenticatedUser } from "../../open-sse/shared/zedAuth.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";
import { parseZedAuthenticatedUserUsage } from "../../open-sse/services/usage/zed.js";

describe("parseZedAuthenticatedUserUsage", () => {
  it("maps numeric limits with plan label and subscription reset date", () => {
    const pro = parseZedAuthenticatedUserUsage({
      plan: {
        plan_v3: "zed_pro",
        subscription_period: {
          started_at: "2026-07-01T00:00:00Z",
          ended_at: "2026-08-01T00:00:00Z",
        },
        usage: { edit_predictions: { used: 12, limit: 50 } },
      },
    });
    expect(pro.plan).toBe("Zed Pro");
    expect(pro.quotas["Edit Predictions"]).toMatchObject({
      used: 12,
      total: 50,
      remainingPercentage: 76,
      resetAt: "2026-08-01T00:00:00.000Z",
    });
  });

  it("parses numeric string limits and trial plan labels", () => {
    const trialStr = parseZedAuthenticatedUserUsage({
      plan: {
        plan_v3: "zed_pro_trial",
        usage: { edit_predictions: { used: 5, limit: "25" } },
      },
    });
    expect(trialStr.plan).toBe("Zed Pro Trial");
    expect(trialStr.quotas["Edit Predictions"]).toMatchObject({
      used: 5,
      total: 25,
      remainingPercentage: 80,
    });
  });

  it("parses object-wrapped limited quotas", () => {
    const objLimit = parseZedAuthenticatedUserUsage({
      plan: {
        plan_v3: "zed_pro",
        usage: { edit_predictions: { used: 10, limit: { limited: 40 } } },
      },
    });
    expect(objLimit.quotas["Edit Predictions"]).toMatchObject({
      used: 10,
      total: 40,
      remainingPercentage: 75,
    });
  });

  it.each(["unlimited", { unlimited: true }])(
    "maps unlimited limit form %j to unlimited quota",
    (unlimitedForm) => {
      const parsed = parseZedAuthenticatedUserUsage({
        plan: {
          plan_v3: "zed_pro",
          usage: { edit_predictions: { used: 999, limit: unlimitedForm } },
        },
      });
      expect(parsed.quotas["Edit Predictions"]).toMatchObject({
        used: 999,
        total: 0,
        remainingPercentage: 100,
        unlimited: true,
      });
    },
  );

  it("skips token-billed model_requests limit=0 and surfaces token billing notice", () => {
    const tokenBilled = parseZedAuthenticatedUserUsage({
      plan: {
        plan_v3: "zed_student",
        usage: {
          model_requests: { used: 0, limit: { limited: 0 } },
          edit_predictions: { used: 0, limit: "unlimited" },
        },
      },
    });
    expect(tokenBilled.quotas["Hosted Model Requests"]).toBeUndefined();
    expect(tokenBilled.quotas["Edit Predictions"]).toBeDefined();
    expect(tokenBilled.message).toMatch(/token/i);
    expect(tokenBilled.message).toMatch(/dashboard\.zed\.dev/);
  });

  it("surfaces overdue invoice warnings", () => {
    const overdue = parseZedAuthenticatedUserUsage({
      plan: {
        plan_v3: "zed_pro",
        has_overdue_invoices: true,
        usage: { edit_predictions: { used: 0, limit: "unlimited" } },
      },
    });
    expect(overdue.hasOverdueInvoices).toBe(true);
    expect(overdue.message).toMatch(/overdue invoices/i);
  });
});

describe("getUsageForProvider(zed)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns quotas from /client/users/me and normalizes them for QuotaTable", async () => {
    fetchZedAuthenticatedUser.mockResolvedValueOnce({
      plan: {
        plan_v3: "zed_student",
        usage: { edit_predictions: { used: 3, limit: 30 } },
      },
    });

    const usage = await getUsageForProvider({
      provider: "zed",
      accessToken: "plain-token",
      providerSpecificData: { userId: "user-42", systemId: "sys-1" },
    });

    expect(usage.plan).toBe("Zed Student");
    expect(usage.quotas["Edit Predictions"]).toMatchObject({
      used: 3,
      total: 30,
      remainingPercentage: 90,
    });
    expect(fetchZedAuthenticatedUser).toHaveBeenCalledWith(
      {
        accessToken: "plain-token",
        providerSpecificData: { userId: "user-42", systemId: "sys-1" },
      },
      { proxyOptions: null },
    );

    const rows = parseQuotaData("zed", usage);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      name: "Edit Predictions",
      used: 3,
      total: 30,
      remainingPercentage: 90,
    });
  });

  it("requires user id on the connection", async () => {
    const usage = await getUsageForProvider({
      provider: "zed",
      accessToken: "plain-token",
      providerSpecificData: {},
    });
    expect(usage.message).toMatch(/missing user id/i);
    expect(fetchZedAuthenticatedUser).not.toHaveBeenCalled();
  });
});
