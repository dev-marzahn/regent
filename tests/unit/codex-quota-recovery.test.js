import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  updateProviderConnection: vi.fn(),
  getSettings: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
  refreshAndUpdateCredentials: vi.fn(),
  proxyAwareFetch: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
  updateProviderConnection: mocks.updateProviderConnection,
  getSettings: mocks.getSettings,
  getProxyPools: vi.fn(),
  validateApiKey: vi.fn(),
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: mocks.resolveConnectionProxyConfig,
  pickProxyPoolId: vi.fn(),
}));
vi.mock("@/shared/constants/providers.js", () => ({
  FREE_PROVIDERS: {},
  resolveProviderId: (provider) => provider,
}));
vi.mock("@/sse/services/antigravityQuota.js", () => ({
  getAntigravityQuotaCache: () => new Map(),
  getAntigravityModelQuota: () => null,
}));
vi.mock("@/sse/utils/logger.js", () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }));
vi.mock("@/app/api/usage/[connectionId]/route.js", () => ({
  refreshAndUpdateCredentials: mocks.refreshAndUpdateCredentials,
}));
vi.mock("open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: mocks.proxyAwareFetch,
}));

const MODEL = "gpt-6.2-sol";
const OTHER_MODEL = "gpt-5.3-codex";
const LOCK_UNTIL = "2099-01-01T00:00:00.000Z";

function lockedConnection(overrides = {}) {
  return {
    id: "codex-1",
    provider: "codex",
    authType: "oauth",
    accessToken: "token",
    isActive: true,
    testStatus: "unavailable",
    errorCode: 429,
    lastError: "[429]: The usage limit has been reached",
    lastErrorAt: "2026-11-30T12:07:11.717Z",
    providerSpecificData: {},
    [`modelLock_${MODEL}`]: LOCK_UNTIL,
    ...overrides,
  };
}

function clearedConnection(connection) {
  return {
    ...connection,
    testStatus: "active",
    errorCode: null,
    lastError: null,
    [`modelLock_${MODEL}`]: null,
  };
}

function jsonResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.resolveConnectionProxyConfig.mockResolvedValue({});
  mocks.getSettings.mockResolvedValue({ providerStrategies: {} });
  mocks.refreshAndUpdateCredentials.mockImplementation(async (connection) => ({ connection, refreshed: false }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("Codex usage lock recovery", () => {
  it("clears a stale lock when upstream reports limit_reached is false", async () => {
    const locked = lockedConnection();
    mocks.getProviderConnections.mockResolvedValue([locked]);
    mocks.proxyAwareFetch.mockResolvedValue(
      jsonResponse({ rate_limit: { limit_reached: false, primary_window: { used_percent: 10 } } }),
    );

    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(true);
    expect(mocks.proxyAwareFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.objectContaining({ method: "GET" }),
      expect.objectContaining({ strictProxy: false, proxyPoolId: null }),
    );
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("codex-1", expect.objectContaining({
      testStatus: "active",
      [`modelLock_${MODEL}`]: null,
    }));
  });

  it("keeps the lock when upstream returns HTTP 200 with an empty payload", async () => {
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    mocks.proxyAwareFetch.mockResolvedValue(jsonResponse({}));

    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(false);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("keeps the lock while upstream still reports the limit", async () => {
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    mocks.proxyAwareFetch.mockResolvedValue(jsonResponse({ rate_limit: { limit_reached: true } }));

    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(false);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("keeps the lock when the usage endpoint returns a non-OK status", async () => {
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    mocks.proxyAwareFetch.mockResolvedValue(jsonResponse({ error: "unavailable" }, 503));

    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(false);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("propagates strictProxy and proxyPoolId and refuses recovery when the strict pool fails", async () => {
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    mocks.resolveConnectionProxyConfig.mockResolvedValue({
      connectionProxyEnabled: true,
      connectionProxyUrl: "http://strict-pool.invalid:8080",
      proxyPoolId: "pool-strict-1",
      strictProxy: true,
    });
    const proxyErr = Object.assign(new Error("Strict proxy unavailable"), { code: "PROXY_UNAVAILABLE" });
    mocks.proxyAwareFetch.mockRejectedValue(proxyErr);

    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(false);
    expect(mocks.refreshAndUpdateCredentials).toHaveBeenCalledWith(
      expect.objectContaining({ id: "codex-1" }),
      false,
      expect.objectContaining({ strictProxy: true, proxyPoolId: "pool-strict-1" }),
    );
    expect(mocks.proxyAwareFetch).toHaveBeenCalledWith(
      expect.any(String),
      expect.any(Object),
      expect.objectContaining({ strictProxy: true, proxyPoolId: "pool-strict-1" }),
    );
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("preserves unrelated active cooldowns when clearing a recovered quota lock", async () => {
    const mixed = lockedConnection({
      [`modelLock_${MODEL}`]: LOCK_UNTIL,
      [`modelLockCode_${MODEL}`]: 429,
      [`modelLock_${OTHER_MODEL}`]: LOCK_UNTIL,
      [`modelLockCode_${OTHER_MODEL}`]: 503,
    });
    mocks.getProviderConnections.mockResolvedValue([mixed]);
    mocks.proxyAwareFetch.mockResolvedValue(jsonResponse({ rate_limit: { limit_reached: false } }));

    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(true);
    expect(mocks.updateProviderConnection).toHaveBeenCalledTimes(1);
    const [, patch] = mocks.updateProviderConnection.mock.calls[0];
    expect(patch[`modelLock_${MODEL}`]).toBeNull();
    expect(patch[`modelLockCode_${MODEL}`]).toBeNull();
    expect(patch).not.toHaveProperty(`modelLock_${OTHER_MODEL}`);
    expect(patch).not.toHaveProperty("testStatus");
  });

  it("caches negative probes for the TTL and recovers once the TTL expires", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-01T00:00:00.000Z"));
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    mocks.proxyAwareFetch
      .mockResolvedValueOnce(jsonResponse({ rate_limit: { limit_reached: true } }))
      .mockResolvedValueOnce(jsonResponse({ rate_limit: { limit_reached: false } }));

    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(false);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();

    vi.advanceTimersByTime(30_000);
    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(false);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();

    vi.advanceTimersByTime(31_000);
    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(true);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("codex-1", expect.objectContaining({
      testStatus: "active",
      [`modelLock_${MODEL}`]: null,
    }));
  });

  it("stops probing remaining locked accounts once one account recovers", async () => {
    mocks.getProviderConnections.mockResolvedValue([
      lockedConnection({ id: "codex-1" }),
      lockedConnection({ id: "codex-2" }),
    ]);
    mocks.proxyAwareFetch.mockResolvedValue(jsonResponse({ rate_limit: { limit_reached: false } }));

    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(true);
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(1);
    expect(mocks.updateProviderConnection).toHaveBeenCalledTimes(1);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("codex-1", expect.any(Object));
  });

  it("shares an in-flight probe across concurrent callers", async () => {
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    let resolveFetch;
    mocks.proxyAwareFetch.mockImplementation(
      () => new Promise((resolve) => { resolveFetch = resolve; }),
    );

    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    const first = recoverCodexRateLimitLocks("codex", MODEL);
    const second = recoverCodexRateLimitLocks("codex", MODEL);
    await vi.waitFor(() => expect(resolveFetch).toBeDefined());
    resolveFetch(jsonResponse({ rate_limit: { limit_reached: false } }));

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(mocks.proxyAwareFetch).toHaveBeenCalledTimes(1);
  });

  it("fails open when the probe throws", async () => {
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    mocks.proxyAwareFetch.mockRejectedValue(new Error("network down"));

    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    await expect(recoverCodexRateLimitLocks("codex", MODEL)).resolves.toBe(false);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("ignores providers other than Codex", async () => {
    const { recoverCodexRateLimitLocks } = await import("@/sse/services/codexQuotaRecovery.js");

    await expect(recoverCodexRateLimitLocks("claude", MODEL)).resolves.toBe(false);
    expect(mocks.getProviderConnections).not.toHaveBeenCalled();
  });

  it("retries account selection after clearing the stale lock", async () => {
    const locked = lockedConnection();
    mocks.getProviderConnections
      .mockResolvedValueOnce([locked])
      .mockResolvedValueOnce([locked])
      .mockResolvedValue([clearedConnection(locked)]);
    mocks.proxyAwareFetch.mockResolvedValue(jsonResponse({ rate_limit: { limit_reached: false } }));

    const { getProviderCredentials } = await import("@/sse/services/auth.js");
    const credentials = await getProviderCredentials("codex", null, MODEL);

    expect(credentials).toMatchObject({ connectionId: "codex-1", availableAccountCount: 1 });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("codex-1", expect.objectContaining({
      testStatus: "active",
    }));
  });
});
