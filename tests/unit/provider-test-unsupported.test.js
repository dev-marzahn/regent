import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const saved = vi.hoisted(() => ({ account: null, proxy: {} }));

vi.mock("@/lib/localDb", async (importOriginal) => ({
  ...(await importOriginal()),
  getProviderConnectionById: async () => saved.account,
  getProviderConnections: async () => [saved.account],
  updateProviderConnection: async (_, patch) => {
    saved.account = { ...saved.account, ...patch };
  },
}));
vi.mock("@/lib/network/connectionProxy", async (importOriginal) => ({
  ...(await importOriginal()),
  resolveConnectionProxyConfig: async () => saved.proxy,
}));
vi.mock("@/lib/network/proxyTest", () => ({
  testProxyUrl: async () => ({ ok: false, error: "connect ECONNREFUSED 10.0.0.5:443" }),
}));

import { statsFor } from "@/app/(dashboard)/dashboard/providers/model.ts";
import { testSingleConnection } from "@/app/api/providers/[id]/test/testUtils.js";
import { markAccountUnavailable, releaseRateLimitFromUsage } from "@/sse/services/auth.js";

const MODEL = "demo-model";
const connect = (account) => {
  saved.account = { id: "c1", testStatus: "active", ...account };
};
const failChat = (status, message) =>
  markAccountUnavailable("c1", status, message, saved.account.provider, MODEL);
const shownTag = () => statsFor([saved.account]).errorCode;
const upstreamAnswers = (status) =>
  vi.stubGlobal("fetch", async () => new Response("{}", { status }));

beforeEach(() => {
  saved.proxy = {};
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("testSingleConnection for providers without a test", () => {
  it("reports unsupported and leaves the stored error and status untouched", async () => {
    connect({ provider: "zed", authType: "oauth", accessToken: "t" });
    await failChat(429, "Rate limit reached");
    const before = saved.account;
    const result = await testSingleConnection("c1");
    expect(result.unsupported).toBe(true);
    expect(result.valid).toBeNull();
    expect(saved.account).toBe(before);
    expect(shownTag()).toBe("429");
  });
});

describe("the Providers list's tag after a chat 429 and a failed connection test", () => {
  beforeEach(async () => {
    connect({ provider: "openai", authType: "apikey", apiKey: "invented-key" });
    await failChat(429, "Rate limit reached");
    expect(shownTag()).toBe("429");
  });

  it("shows the refused key, then the status of a later failed chat request", async () => {
    upstreamAnswers(401);
    expect(await testSingleConnection("c1")).toMatchObject({ error: "Invalid API key" });
    expect(shownTag()).toBe("AUTH");

    await failChat(503, "Overloaded");
    expect(shownTag()).toBe("503");
  });

  it("shows the failure at the account's proxy", async () => {
    saved.proxy = { connectionProxyEnabled: true, connectionProxyUrl: "http://10.0.0.5:443" };
    await testSingleConnection("c1");
    expect(shownTag()).toBe("ERR");
  });

  it("still lifts the rate limit once the usage shows quota again", async () => {
    upstreamAnswers(401);
    await testSingleConnection("c1");
    const usage = { quotas: { weekly: { remainingPercentage: 40 } } };
    expect(await releaseRateLimitFromUsage("c1", usage, Date.now() + 1)).toBe(true);
    expect(saved.account[`modelLock_${MODEL}`]).toBeNull();
  });
});
