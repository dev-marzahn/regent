import { describe, it, expect, vi, beforeEach } from "vite-plus/test";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: vi.fn(),
}));

import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { getUsageForProvider } from "../../open-sse/services/usage.js";
import { parseGrokCliBilling } from "../../open-sse/services/usage/grok-cli.js";

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const EXHAUSTED_BILLING = {
  config: {
    currentPeriod: {
      type: "USAGE_PERIOD_TYPE_WEEKLY",
      start: "2026-07-08T00:00:00+00:00",
      end: "2026-07-15T00:00:00+00:00",
    },
    onDemandCap: { val: 0 },
    onDemandUsed: { val: 0 },
    isUnifiedBillingUser: true,
    prepaidBalance: { val: 0 },
    topUpMethod: "TOP_UP_METHOD_SAVED_PAYMENT_METHOD",
    billingPeriodStart: "2026-07-08T00:00:00+00:00",
    billingPeriodEnd: "2026-07-15T00:00:00+00:00",
  },
};

const ACTIVE_BILLING = {
  config: {
    currentPeriod: {
      type: "USAGE_PERIOD_TYPE_WEEKLY",
      start: "2026-07-08T00:00:00+00:00",
      end: "2026-07-15T00:00:00+00:00",
    },
    onDemandCap: { val: 100 },
    onDemandUsed: { val: 35 },
    isUnifiedBillingUser: true,
    prepaidBalance: { val: 12.5 },
    billingPeriodStart: "2026-07-08T00:00:00+00:00",
    billingPeriodEnd: "2026-07-15T00:00:00+00:00",
  },
};

const USER_PROFILE = {
  userId: "d84768dd-224d-4052-ba49-0d336fa9160c",
  email: "user@example.com",
  hasGrokCodeAccess: true,
  subscriptionTier: null,
};

describe("parseGrokCliBilling", () => {
  it("maps on-demand cap/used and prepaid balance", () => {
    const parsed = parseGrokCliBilling(ACTIVE_BILLING, USER_PROFILE);

    expect(parsed.plan).toBe("Grok Code");
    expect(parsed.quotas["On-demand"]).toMatchObject({
      used: 35,
      total: 100,
      remainingPercentage: 65,
    });
    expect(parsed.quotas.Prepaid).toMatchObject({ used: 0, total: 12.5, remainingPercentage: 100 });
    expect(parsed.exhausted).toBe(false);
  });

  it("marks a depleted free or promo account as exhausted", () => {
    const parsed = parseGrokCliBilling(EXHAUSTED_BILLING, USER_PROFILE);

    expect(parsed.quotas["On-demand"].remainingPercentage).toBe(0);
    expect(parsed.exhausted).toBe(true);
  });

  it("uses subscriptionTier for the plan when present", () => {
    const parsed = parseGrokCliBilling(ACTIVE_BILLING, {
      ...USER_PROFILE,
      subscriptionTier: "super_grok",
    });

    expect(parsed.plan).toBe("Super Grok");
  });

  it("does not report paid subscription access as depleted on-demand credit", () => {
    const parsed = parseGrokCliBilling(EXHAUSTED_BILLING, {
      ...USER_PROFILE,
      subscriptionTier: "XPremiumPlus",
    });

    expect(parsed.plan).toBe("XPremiumPlus");
    expect(parsed.subscriptionAccess).toBe(true);
    expect(parsed.quotas).toEqual({});
    expect(parsed.exhausted).toBe(false);
  });

  it("maps creditUsagePercent to a single Weekly SuperGrok bar and ignores productUsage", () => {
    const parsed = parseGrokCliBilling(
      {
        config: {
          currentPeriod: {
            type: "USAGE_PERIOD_TYPE_WEEKLY",
            start: "2026-07-17T12:42:26.494595+00:00",
            end: "2026-07-24T12:42:26.494595+00:00",
          },
          creditUsagePercent: 99.0,
          onDemandCap: { val: 0 },
          onDemandUsed: { val: 0 },
          productUsage: [
            { product: "GrokBuild", usagePercent: 97.0 },
            { product: "GrokImagine", usagePercent: 2.0 },
          ],
          isUnifiedBillingUser: true,
          prepaidBalance: { val: 0 },
          billingPeriodStart: "2026-07-17T12:42:26.494595+00:00",
          billingPeriodEnd: "2026-07-24T12:42:26.494595+00:00",
        },
      },
      { subscriptionTier: "XPremiumPlus", hasGrokCodeAccess: true },
    );

    expect(parsed.quotas["Weekly SuperGrok"]).toMatchObject({
      used: 99,
      total: 100,
      remainingPercentage: 1,
      resetAt: "2026-07-24T12:42:26.494Z",
      unlimited: false,
    });
    expect(Object.keys(parsed.quotas)).toEqual(["Weekly SuperGrok"]);
    expect(parsed.exhausted).toBe(false);
  });

  it("maps current monthly fields and snake-case subscription tier", () => {
    const parsed = parseGrokCliBilling(
      {
        monthlyLimit: { val: 1000 },
        includedUsed: { val: 275 },
        totalUsed: { val: 300 },
        resetAt: "2026-08-01T00:00:00Z",
      },
      { subscription_tier: "premium_plus" },
    );

    expect(parsed.plan).toBe("Premium Plus");
    expect(parsed.quotas["Monthly included"]).toMatchObject({
      used: 275,
      total: 1000,
      remainingPercentage: 72.5,
      resetAt: "2026-08-01T00:00:00.000Z",
    });
  });
});

function encodeVarint(value) {
  const bytes = [];
  let v = BigInt(value);
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) byte |= 0x80;
    bytes.push(byte);
  } while (v !== 0n);
  return Buffer.from(bytes);
}

function encodeTag(fieldNumber, wireType) {
  return encodeVarint((fieldNumber << 3) | wireType);
}

function encodeFixed32Field(fieldNumber, value) {
  const body = Buffer.alloc(4);
  body.writeFloatLE(value, 0);
  return Buffer.concat([encodeTag(fieldNumber, 5), body]);
}

function encodeLengthDelimited(fieldNumber, body) {
  return Buffer.concat([encodeTag(fieldNumber, 2), encodeVarint(body.length), body]);
}

function encodeVarintField(fieldNumber, value) {
  return Buffer.concat([encodeTag(fieldNumber, 0), encodeVarint(value)]);
}

function encodeTimestampField(fieldNumber, seconds, nanos) {
  const parts = [];
  if (seconds !== 0) parts.push(encodeVarintField(1, seconds));
  if (nanos !== 0) parts.push(encodeVarintField(2, nanos));
  return encodeLengthDelimited(fieldNumber, Buffer.concat(parts));
}

function buildCreditsResponseBuffer(usageRatio, resetSeconds, resetNanos) {
  const creditsInfo = Buffer.concat([
    encodeFixed32Field(1, usageRatio),
    encodeTimestampField(5, resetSeconds, resetNanos),
  ]);
  const topMessage = encodeLengthDelimited(1, creditsInfo);
  const header = Buffer.alloc(5);
  header[0] = 0x00;
  header.writeUInt32BE(topMessage.length, 1);
  return Buffer.concat([header, topMessage]);
}

function binaryResponse(buffer, status = 200) {
  return new Response(buffer, {
    status,
    headers: { "content-type": "application/grpc-web+proto" },
  });
}

function accessTokenWithTier(tier) {
  const payload = Buffer.from(JSON.stringify({ tier })).toString("base64url");
  return `header.${payload}.signature`;
}

const EMPTY_GRPC_WEB_FRAME = Buffer.from([0, 0, 0, 0, 0]);
const GRPC_CREDITS_URL = "https://grok.com/grok_api_v2.GrokBuildBilling/GetGrokCreditsConfig";
const PAID_PROFILE = { ...USER_PROFILE, subscriptionTier: "XPremiumPlus" };

describe("getUsageForProvider(grok-cli)", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("returns normalized quotas from billing and user endpoints without the gRPC fallback", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(ACTIVE_BILLING))
      .mockResolvedValueOnce(jsonResponse(USER_PROFILE));

    const usage = await getUsageForProvider({
      provider: "grok-cli",
      accessToken: "test-token",
      providerSpecificData: {
        email: "user@example.com",
        userId: "d84768dd-224d-4052-ba49-0d336fa9160c",
      },
    });

    const [billingUrl, billingOpts] = proxyAwareFetch.mock.calls[0];
    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("Grok Code");
    expect(usage.quotas["On-demand"]).toMatchObject({
      used: 35,
      total: 100,
      remainingPercentage: 65,
    });
    expect(usage.quotas.Prepaid).toMatchObject({ used: 0, total: 12.5, remainingPercentage: 100 });
    expect(billingUrl).toContain("/v1/billing");
    expect(billingOpts.headers.Authorization).toBe("Bearer test-token");
    expect(billingOpts.headers["x-xai-token-auth"]).toBe("xai-grok-cli");
    expect(billingOpts.headers["x-grok-client-version"]).toBeTruthy();
    expect(billingOpts.headers["x-grok-client-identifier"]).toBe("grok-shell");
    expect(billingOpts.headers["x-userid"]).toBe("d84768dd-224d-4052-ba49-0d336fa9160c");
    expect(proxyAwareFetch.mock.calls).toHaveLength(2);
  });

  it("surfaces an auth-expired message on 401 without the gRPC fallback", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({ error: "unauthorized" }, 401))
      .mockResolvedValueOnce(jsonResponse(USER_PROFILE));

    const usage = await getUsageForProvider({ provider: "grok-cli", accessToken: "expired" });

    expect(usage.message).toMatch(/expired|re-authorize/i);
    expect(proxyAwareFetch.mock.calls).toHaveLength(2);
  });

  it("returns a depleted on-demand bar without a blocking message when the cap is zero", async () => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(EXHAUSTED_BILLING))
      .mockResolvedValueOnce(jsonResponse(USER_PROFILE));

    const usage = await getUsageForProvider({ provider: "grok-cli", accessToken: "test-token" });

    expect(usage.message).toBeUndefined();
    expect(usage.quotas["On-demand"].remainingPercentage).toBe(0);
    expect(usage.quotas["On-demand"].total).toBe(1);
    expect(proxyAwareFetch.mock.calls).toHaveLength(2);
  });

  it("falls back to GetGrokCreditsConfig gRPC when a paid subscription has no REST numeric quota", async () => {
    const accessToken = accessTokenWithTier(5);
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(EXHAUSTED_BILLING))
      .mockResolvedValueOnce(jsonResponse(PAID_PROFILE))
      .mockResolvedValueOnce(
        binaryResponse(buildCreditsResponseBuffer(0.35, 1784825940, 867850000)),
      );

    const usage = await getUsageForProvider({ provider: "grok-cli", accessToken });

    const [grpcUrl, grpcOpts] = proxyAwareFetch.mock.calls[2];
    expect(usage.message).toBeUndefined();
    expect(usage.plan).toBe("SuperGrok Heavy");
    expect(usage.quotas["Weekly SuperGrok"]).toMatchObject({
      used: 35,
      total: 100,
      remainingPercentage: 65,
      resetAt: "2026-07-23T16:59:00.868Z",
      unlimited: false,
    });
    expect(grpcUrl).toBe(GRPC_CREDITS_URL);
    expect(grpcOpts.method).toBe("POST");
    expect(grpcOpts.headers.Authorization).toBe(`Bearer ${accessToken}`);
    expect(grpcOpts.headers["Content-Type"]).toBe("application/grpc-web+proto");
    expect(grpcOpts.headers["X-Grpc-Web"]).toBe("1");
    expect(Buffer.from(grpcOpts.body)).toEqual(EMPTY_GRPC_WEB_FRAME);
  });

  it.each([
    {
      name: "the gRPC call answers 500",
      grpc: () => proxyAwareFetch.mockResolvedValueOnce(binaryResponse(Buffer.alloc(0), 500)),
    },
    {
      name: "the gRPC network is down",
      grpc: () => proxyAwareFetch.mockRejectedValueOnce(new Error("network down")),
    },
  ])("keeps the subscription message when REST is empty and $name", async ({ grpc }) => {
    proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse(EXHAUSTED_BILLING))
      .mockResolvedValueOnce(jsonResponse(PAID_PROFILE));
    grpc();

    const usage = await getUsageForProvider({ provider: "grok-cli", accessToken: "test-token" });

    expect(usage.plan).toBe("XPremiumPlus");
    expect(usage.message).toMatch(/active.*numeric included quota/i);
    expect(usage.quotas).toEqual({});
  });
});
