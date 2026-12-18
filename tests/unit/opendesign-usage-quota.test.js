import { describe, it, expect, vi, beforeEach } from "vite-plus/test";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { PROVIDERS } from "../../open-sse/providers/index.js";
import {
  USAGE_SUPPORTED_PROVIDERS,
  USAGE_APIKEY_PROVIDERS,
} from "../../src/shared/constants/providers.js";
import { parseQuotaData } from "../../src/app/(dashboard)/dashboard/usage/components/ProviderLimits/utils.js";

const API_BASE = "https://amr-api.open-design.ai/api/v1";
const WORKSPACES_URL = `${API_BASE}/workspaces`;
const WS = "c9cvnjeqq8watiii2r7p3k6g";
const PREFLIGHT_URL = `${API_BASE}/workspaces/${WS}/billing/preflight`;
const CONTROL_KEY = "vela_ctrl_test_key";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function planWindow(durationSeconds, usedCredits, limitCredits, resetsAt) {
  return {
    policyId: `policy_${durationSeconds}`,
    durationSeconds,
    resetMode: "anchored_recurring",
    usedCredits,
    limitCredits,
    remainingCredits: (BigInt(limitCredits) - BigInt(usedCredits)).toString(),
    windowStart: "2026-11-11T21:18:32.000Z",
    resetsAt,
  };
}

const SAMPLE_WORKSPACES = { items: [{ workspaceId: WS, name: "default" }] };

const SAMPLE_PREFLIGHT = {
  schemaVersion: 1,
  workspaceId: WS,
  workspaceMemberId: "eo67bhvpdut20r60qivuffrq",
  generatedAt: "2026-11-12T01:01:20.972Z",
  balanceUsd: "1.1000",
  codingPlan: {
    workspaceId: WS,
    eligible: true,
    tier: "go",
    windows: [
      planWindow(18000, "32210", "50000", "2026-11-12T02:18:32.000Z"),
      planWindow(604800, "74282", "150000", "2026-11-18T11:18:32.000Z"),
    ],
  },
  modelCovered: true,
  funding: "coding_plan",
  fundingCheck: "available",
  billingMode: "shared",
  taskCheck: "ready",
};

const SAMPLE_WALLET = {
  balanceUsd: "1.1000",
  expiresAt: "2026-11-14T11:11:53.424Z",
  updatedAt: "2026-11-11T11:18:41.592Z",
  billingScopeVersion: 2,
  workspaceId: WS,
  workspaceMemberId: "eo67bhvpdut20r60qivuffrq",
};

const PS = { opendesignControlKey: CONTROL_KEY };

function mockRoutes({
  workspaces = SAMPLE_WORKSPACES,
  preflight = SAMPLE_PREFLIGHT,
  wallet = SAMPLE_WALLET,
  workspaceId = WS,
} = {}) {
  const preflightUrl = `${API_BASE}/workspaces/${workspaceId}/billing/preflight`;
  const balanceUrl = `${API_BASE}/workspaces/${workspaceId}/wallet/balance`;
  proxyAwareFetch.mockImplementation(async (url) => {
    if (url === WORKSPACES_URL) {
      return workspaces instanceof Response ? workspaces : jsonResponse(workspaces);
    }
    if (url === preflightUrl) {
      if (preflight instanceof Error) throw preflight;
      return preflight instanceof Response ? preflight : jsonResponse(preflight);
    }
    if (url === balanceUrl) {
      if (wallet instanceof Error) throw wallet;
      return wallet instanceof Response ? wallet : jsonResponse(wallet);
    }
    throw new Error(`unexpected URL ${url}`);
  });
}

const callUsage = (overrides = {}) =>
  getUsageForProvider({
    provider: "opendesign-go",
    apiKey: "sk-amr-runtime-key",
    providerSpecificData: PS,
    ...overrides,
  });

describe("opendesign-go registry usage flags", () => {
  it("opts into the apikey quota dashboard and publishes control-plane usage url", () => {
    expect(USAGE_SUPPORTED_PROVIDERS).toContain("opendesign-go");
    expect(USAGE_APIKEY_PROVIDERS).toContain("opendesign-go");
    expect(PROVIDERS["opendesign-go"].usage).toEqual({ url: WORKSPACES_URL });
    expect(PROVIDERS["opendesign-go"].baseUrl).toBe(
      "https://amr-link.open-design.ai/v1/chat/completions",
    );
    expect(PROVIDERS["opendesign-go"].timeoutMs).toBe(180000);
    expect(PROVIDERS["opendesign-go"].retry).toEqual({ 502: { attempts: 1, delayMs: 2000 } });
  });

  it("lifts the chat lane's OpenRouter-style reasoning alias", () => {
    expect(PROVIDERS["opendesign-go"].quirks?.reasoningAliasFields).toBe(true);
  });
});

describe("getUsageForProvider(opendesign-go)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("renders 5h/7d windows and wallet balance while sending only the control key and workspace header", async () => {
    mockRoutes();

    const usage = await callUsage();

    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("OpenDesign Go");
    expect(Object.keys(usage.quotas)).toEqual(["Session (5h)", "Weekly (7d)", "Balance ($)"]);
    expect(usage.quotas["Session (5h)"]).toEqual({
      used: 32210,
      total: 50000,
      remainingPercentage: 35.58,
      resetAt: "2026-11-12T02:18:32.000Z",
      unlimited: false,
    });
    expect(usage.quotas["Weekly (7d)"]).toEqual({
      used: 74282,
      total: 150000,
      remainingPercentage: 50.48,
      resetAt: "2026-11-18T11:18:32.000Z",
      unlimited: false,
    });
    expect(usage.quotas["Balance ($)"]).toEqual({
      used: 0,
      total: 1.1,
      remainingPercentage: 100,
      resetAt: null,
      unlimited: false,
      unit: "USD",
    });

    const discovery = proxyAwareFetch.mock.calls.find(([url]) => url === WORKSPACES_URL);
    expect(discovery[1].headers.Authorization).toBe(`Bearer ${CONTROL_KEY}`);
    expect(discovery[1].headers["x-vela-workspace-id"]).toBeUndefined();

    const preflight = proxyAwareFetch.mock.calls.find(([url]) => url === PREFLIGHT_URL);
    expect(preflight[1].headers["x-vela-workspace-id"]).toBe(WS);
    expect(preflight[1].headers.accept).toBe("application/json");
    expect(JSON.stringify(proxyAwareFetch.mock.calls)).not.toContain("sk-amr-runtime-key");
    expect(preflight[1].signal).toBeInstanceOf(AbortSignal);
  });

  it("keeps big credit strings exact instead of float-rounding them", async () => {
    mockRoutes({
      preflight: {
        workspaceId: WS,
        codingPlan: {
          eligible: true,
          windows: [
            planWindow(18000, "4503599627370497", "9007199254740994", "2026-11-12T02:18:32.000Z"),
          ],
        },
      },
    });

    const usage = await callUsage();
    const row = usage.quotas["Session (5h)"];
    expect(row.remainingPercentage).toBe(50);
    expect(row.used).not.toBe(row.total);

    vi.clearAllMocks();
    mockRoutes({
      preflight: {
        workspaceId: WS,
        codingPlan: {
          eligible: true,
          windows: [planWindow(604800, "9007199254740993", "9007199254740994", null)],
        },
      },
    });

    const big = await callUsage();
    expect(big.quotas["Weekly (7d)"].remainingPercentage).toBe(0);
    expect(Number.isFinite(big.quotas["Weekly (7d)"].remainingPercentage)).toBe(true);
    expect(big.quotas["Weekly (7d)"].used).toBe(9007199254740992);
    expect(big.quotas["Weekly (7d)"].resetAt).toBeNull();
  });

  it("asks for the Control Key when it is missing and never touches the network", async () => {
    const usage = await getUsageForProvider({
      provider: "opendesign-go",
      apiKey: "sk-amr-runtime-key",
      providerSpecificData: {},
    });

    expect(usage.message).toMatch(/control key not configured/i);
    expect(usage.message).toMatch(/vela_ctrl/);
    expect(usage.message).toMatch(/sk-amr/);
    expect(usage.quotas).toBeUndefined();
    expect(proxyAwareFetch).not.toHaveBeenCalled();
  });

  it("keeps the 5h/7d rows when the wallet read fails", async () => {
    mockRoutes({ wallet: jsonResponse({ error: "wallet down" }, 500) });
    const noWallet = await callUsage();
    expect(noWallet.message).toBeUndefined();
    expect(noWallet.quotas["Session (5h)"].used).toBe(32210);
    expect(noWallet.quotas["Weekly (7d)"].used).toBe(74282);
    expect(noWallet.quotas["Balance ($)"]).toBeUndefined();
  });

  it("keeps the balance row when preflight fails", async () => {
    mockRoutes({ preflight: new Error("preflight timeout") });
    const noPreflight = await callUsage();
    expect(noPreflight.message).toBeUndefined();
    expect(Object.keys(noPreflight.quotas)).toEqual(["Balance ($)"]);
    expect(noPreflight.quotas["Balance ($)"].total).toBe(1.1);
  });

  it("returns a message only when both preflight and wallet fail", async () => {
    mockRoutes({
      preflight: jsonResponse({ error: "boom" }, 500),
      wallet: new Error("ECONNRESET"),
    });
    const bothFailed = await callUsage();
    expect(bothFailed.quotas).toBeUndefined();
    expect(bothFailed.message).toMatch(/Could not read OpenDesign Go quota/i);
    expect(bothFailed.message).toMatch(/preflight/);
    expect(bothFailed.message).toMatch(/wallet/);
  });

  it("rejects answers carrying another workspaceId when both sides mismatch", async () => {
    mockRoutes({
      preflight: { ...SAMPLE_PREFLIGHT, workspaceId: "someone-else" },
      wallet: { ...SAMPLE_WALLET, workspaceId: "someone-else" },
    });
    const both = await callUsage();
    expect(both.quotas).toBeUndefined();
    expect(both.message).toMatch(/workspaceId mismatch/i);
  });

  it("drops only the mismatched side when one response carries another workspaceId", async () => {
    mockRoutes({ preflight: { ...SAMPLE_PREFLIGHT, workspaceId: "someone-else" } });
    const one = await callUsage();
    expect(Object.keys(one.quotas)).toEqual(["Balance ($)"]);
  });

  it("shows only the balance when the coding plan is ineligible", async () => {
    mockRoutes({
      preflight: {
        ...SAMPLE_PREFLIGHT,
        codingPlan: { workspaceId: WS, eligible: false, tier: "go", windows: [] },
      },
    });
    const usage = await callUsage();
    expect(usage.message).toBeUndefined();
    expect(Object.keys(usage.quotas)).toEqual(["Balance ($)"]);
  });

  it("explains an empty dashboard when neither source has a renderable row", async () => {
    mockRoutes({
      preflight: { ...SAMPLE_PREFLIGHT, codingPlan: { eligible: false, windows: [] } },
      wallet: { workspaceId: WS },
    });
    const empty = await callUsage();
    expect(empty.quotas).toEqual({});
    expect(empty.message).toMatch(/reports no quota/i);
  });

  it("returns a message without throwing when the workspace list fails", async () => {
    mockRoutes({ workspaces: jsonResponse({ error: "unauthorized" }, 401) });
    const wsFail = await callUsage();
    expect(wsFail.message).toMatch(/resolve the OpenDesign workspace/i);
    expect(wsFail.message).toMatch(/401/);
    expect(wsFail.quotas).toBeUndefined();
  });

  it("refuses to guess across multiple workspaces without fetching preflight or wallet", async () => {
    const otherWs = "qzpqi2ov15kn454cvdnp0965";
    mockRoutes({ workspaces: { items: [{ workspaceId: otherWs }, { workspaceId: WS }] } });
    const ambiguous = await callUsage();
    expect(ambiguous.quotas).toBeUndefined();
    expect(ambiguous.message).toMatch(/sees 2 workspaces/i);
    expect(ambiguous.message).toContain(otherWs);
    expect(ambiguous.message).toContain(WS);
    const fetched = proxyAwareFetch.mock.calls.map(([url]) => url);
    expect(fetched.some((url) => url.includes("/billing/preflight"))).toBe(false);
    expect(fetched.some((url) => url.includes("/wallet/balance"))).toBe(false);
  });

  it("uses the pinned workspace id without calling workspace discovery", async () => {
    const otherWs = "qzpqi2ov15kn454cvdnp0965";
    mockRoutes({
      workspaces: { items: [{ workspaceId: otherWs }, { workspaceId: WS }] },
      preflight: {
        ...SAMPLE_PREFLIGHT,
        workspaceId: otherWs,
        codingPlan: { ...SAMPLE_PREFLIGHT.codingPlan, workspaceId: otherWs },
      },
      wallet: { ...SAMPLE_WALLET, workspaceId: otherWs },
      workspaceId: otherWs,
    });
    const pinned = await callUsage({
      providerSpecificData: { ...PS, opendesignWorkspaceId: otherWs },
    });
    expect(Object.keys(pinned.quotas)).toEqual(["Session (5h)", "Weekly (7d)", "Balance ($)"]);
    const fetched = proxyAwareFetch.mock.calls.map(([url]) => url);
    expect(fetched.some((url) => url === WORKSPACES_URL)).toBe(false);
    expect(fetched.some((url) => url.includes(otherWs))).toBe(true);
  });
});

describe("parseQuotaData(opendesign-go)", () => {
  it("forwards remainingPercentage, unlimited and unit to the dashboard rows", async () => {
    vi.clearAllMocks();
    mockRoutes();
    const usage = await callUsage();
    const rows = parseQuotaData("opendesign-go", usage);
    expect(rows.map((r) => r.name)).toEqual(["Session (5h)", "Weekly (7d)", "Balance ($)"]);
    expect(rows[0]).toMatchObject({
      name: "Session (5h)",
      used: 32210,
      total: 50000,
      remainingPercentage: 35.58,
    });
    expect(rows[1]).toMatchObject({ used: 74282, total: 150000, remainingPercentage: 50.48 });
    expect(rows[2]).toMatchObject({
      total: 1.1,
      remainingPercentage: 100,
      unit: "USD",
      unlimited: false,
    });
  });
});
