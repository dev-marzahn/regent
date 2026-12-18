import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  getProviderConnections: vi.fn(),
  getProviderConnectionById: vi.fn(),
  updateProviderConnection: vi.fn(),
  getSettings: vi.fn(),
  resolveConnectionProxyConfig: vi.fn(),
  refreshAndUpdateCredentials: vi.fn(),
  getClaudeUsage: vi.fn(),
  consumeClaudeResetGrant: vi.fn(),
}));

vi.mock("open-sse/index.js", () => ({}));
vi.mock("@/lib/localDb", () => ({
  getProviderConnections: mocks.getProviderConnections,
  getProviderConnectionById: mocks.getProviderConnectionById,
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
  resolveProviderId: (provider) => (provider === "cc" ? "claude" : provider),
}));
vi.mock("@/sse/services/antigravityQuota.js", () => ({
  getAntigravityQuotaCache: () => new Map(),
  getAntigravityModelQuota: () => null,
}));
vi.mock("@/sse/utils/logger.js", () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn() }));
vi.mock("@/lib/connectionCredentials.js", () => ({
  refreshAndUpdateCredentials: mocks.refreshAndUpdateCredentials,
}));
vi.mock("open-sse/services/usage/claude.js", () => ({
  getClaudeUsage: mocks.getClaudeUsage,
}));
vi.mock("open-sse/services/usage.js", () => ({
  getCodexUsage: vi.fn(),
  getCodexRateLimitResetCredits: vi.fn(),
  consumeCodexRateLimitResetCredit: vi.fn(),
  consumeClaudeResetGrant: mocks.consumeClaudeResetGrant,
  getUsageForProvider: vi.fn(),
}));

const MODEL = "claude-opus-5-5";
const LOCK_UNTIL = "2099-01-01T00:00:00.000Z";

function lockedConnection(overrides = {}) {
  return {
    id: "claude-1",
    provider: "claude",
    authType: "oauth",
    accessToken: "token",
    isActive: true,
    testStatus: "unavailable",
    errorCode: 429,
    lastError: "[429]: This request would exceed your account's rate limit.",
    lastErrorAt: "2026-12-06T23:00:00.000Z",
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

function healthyUsage(overrides = {}) {
  return {
    plan: "Claude Code",
    quotas: {
      "session (5h)": { used: 10, total: 100, remaining: 90, remainingPercentage: 90 },
      "weekly (7d)": { used: 15, total: 100, remaining: 85, remainingPercentage: 85 },
      ...overrides,
    },
  };
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mocks.getProviderConnectionById.mockReset();
  mocks.resolveConnectionProxyConfig.mockResolvedValue({});
  mocks.getSettings.mockResolvedValue({ providerStrategies: {} });
  mocks.refreshAndUpdateCredentials.mockImplementation(async (connection) => ({ connection, refreshed: false }));
});

afterEach(() => {
  vi.useRealTimers();
});

describe("isClaudeUsageAvailable", () => {
  it("returns true when all applicable windows are below 100%", async () => {
    const { isClaudeUsageAvailable } = await import("@/sse/services/claudeQuotaRecovery.js");
    expect(isClaudeUsageAvailable(healthyUsage(), MODEL)).toBe(true);
  });

  it("returns false when session or weekly window is exhausted", async () => {
    const { isClaudeUsageAvailable } = await import("@/sse/services/claudeQuotaRecovery.js");
    expect(isClaudeUsageAvailable(healthyUsage({ "session (5h)": { used: 100, remainingPercentage: 0 } }), MODEL)).toBe(false);
    expect(isClaudeUsageAvailable(healthyUsage({ "weekly (7d)": { used: 100, remainingPercentage: 0 } }), MODEL)).toBe(false);
  });

  it("respects model-scoped weekly windows", async () => {
    const { isClaudeUsageAvailable } = await import("@/sse/services/claudeQuotaRecovery.js");
    const opusExhausted = healthyUsage({ "weekly opus (7d)": { used: 100, remainingPercentage: 0 } });
    expect(isClaudeUsageAvailable(opusExhausted, "claude-opus-5-5")).toBe(false);
    expect(isClaudeUsageAvailable(opusExhausted, "claude-sonnet-5-5")).toBe(true);
    expect(isClaudeUsageAvailable(opusExhausted, null)).toBe(false);
  });

  it("returns false for soft-failure or non-OAuth payloads", async () => {
    const { isClaudeUsageAvailable } = await import("@/sse/services/claudeQuotaRecovery.js");
    expect(isClaudeUsageAvailable({ message: "Claude connected. Unable to fetch usage" }, MODEL)).toBe(false);
    expect(isClaudeUsageAvailable({ plan: "Unknown", quotas: {} }, MODEL)).toBe(false);
  });
});

describe("Claude usage lock recovery", () => {
  it("clears a stale lock when live OAuth usage reports capacity available", async () => {
    const locked = lockedConnection();
    mocks.getProviderConnections.mockResolvedValue([locked]);
    mocks.getProviderConnectionById.mockResolvedValue(locked);
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage());

    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(true);
    expect(mocks.getClaudeUsage).toHaveBeenCalledWith(
      "token",
      expect.objectContaining({ strictProxy: false }),
      { force: true }
    );
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("claude-1", expect.objectContaining({
      testStatus: "active",
      [`modelLock_${MODEL}`]: null,
    }));
  });

  it("leaves unrelated model failures in place when a quota recovers", async () => {
    const connection = lockedConnection({ modelLock_other: LOCK_UNTIL, modelLockCode_other: 403 });
    mocks.getProviderConnections.mockResolvedValue([connection]);
    mocks.getProviderConnectionById.mockResolvedValue(connection);
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage());
    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");
    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(true);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("claude-1", { [`modelLock_${MODEL}`]: null });
  });

  it("keeps the lock while upstream still reports 100% utilization", async () => {
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage({ "session (5h)": { used: 100, remainingPercentage: 0 } }));

    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(false);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("does not reuse a successful probe for a new lock inside the throttle window", async () => {
    const locked = lockedConnection();
    const relocked = lockedConnection({ [`modelLock_${MODEL}`]: "2099-01-02T00:00:00.000Z" });
    mocks.getProviderConnections.mockResolvedValueOnce([locked]).mockResolvedValue([relocked]);
    mocks.getProviderConnectionById.mockResolvedValueOnce(locked).mockResolvedValue(relocked);
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage());
    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(true);
    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(false);
    expect(mocks.getClaudeUsage).toHaveBeenCalledTimes(1);
    expect(mocks.updateProviderConnection).toHaveBeenCalledTimes(1);
  });

  it("checks concurrent model locks against their own weekly windows", async () => {
    const sonnet = "claude-sonnet-5-5";
    const locked = lockedConnection({ [`modelLock_${sonnet}`]: LOCK_UNTIL });
    mocks.getProviderConnections.mockResolvedValue([locked]);
    mocks.getProviderConnectionById.mockResolvedValue(locked);
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage({ "weekly opus (7d)": { used: 100 } }));
    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(Promise.all([MODEL, sonnet].map((model) => recoverClaudeRateLimitLocks("claude", model))))
      .resolves.toEqual([false, true]);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith(locked.id, { [`modelLock_${sonnet}`]: null });
  });

  it("throttles repeat probes after an exhausted window", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    mocks.getProviderConnectionById.mockResolvedValue(lockedConnection());
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage({ "session (5h)": { used: 100, remainingPercentage: 0 } }));

    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(false);

    mocks.getClaudeUsage.mockResolvedValue(healthyUsage());
    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(false);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("rechecks an exhausted window once the throttle expires", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const locked = lockedConnection();
    mocks.getProviderConnections.mockResolvedValue([locked]);
    mocks.getProviderConnectionById.mockResolvedValue(locked);
    mocks.getClaudeUsage.mockResolvedValueOnce(healthyUsage({ "session (5h)": { used: 100 } }))
      .mockResolvedValue(healthyUsage());
    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(false);
    vi.setSystemTime(Date.now() + 300_000);
    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(true);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("claude-1", expect.objectContaining({ testStatus: "active" }));
  });

  it("lets concurrent selections share one in-flight probe and its outcome", async () => {
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    mocks.getProviderConnectionById.mockResolvedValue(lockedConnection());
    let finishUsage;
    mocks.getClaudeUsage.mockReturnValue(new Promise((resolve) => { finishUsage = resolve; }));

    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    const first = recoverClaudeRateLimitLocks("claude", MODEL);
    const second = recoverClaudeRateLimitLocks("claude", MODEL);
    await vi.waitFor(() => expect(mocks.getClaudeUsage).toHaveBeenCalledTimes(1));
    finishUsage(healthyUsage());

    await expect(Promise.all([first, second])).resolves.toEqual([true, true]);
    expect(mocks.getClaudeUsage).toHaveBeenCalledTimes(1);
    expect(mocks.updateProviderConnection).toHaveBeenCalledTimes(1);
  });

  it("probes a rate-limit lock even when a later failure on another model changed the connection error", async () => {
    const connection = lockedConnection({
      errorCode: 403,
      [`modelLockCode_${MODEL}`]: 429,
      modelLock_other: LOCK_UNTIL,
      modelLockCode_other: 403,
    });
    mocks.getProviderConnections.mockResolvedValue([connection]);
    mocks.getProviderConnectionById.mockResolvedValue(connection);
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage());

    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(true);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("claude-1", {
      [`modelLock_${MODEL}`]: null,
      [`modelLockCode_${MODEL}`]: null,
    });
  });

  it("does not probe a model whose lock came from a non-rate-limit failure", async () => {
    const connection = lockedConnection({ errorCode: 429, [`modelLockCode_${MODEL}`]: 403 });
    mocks.getProviderConnections.mockResolvedValue([connection]);
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage());

    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(false);
    expect(mocks.getClaudeUsage).not.toHaveBeenCalled();
  });

  it("keeps a lock re-recorded while the usage was being fetched", async () => {
    const stale = lockedConnection();
    const relocked = lockedConnection({ [`modelLock_${MODEL}`]: "2099-06-01T00:00:00.000Z" });
    mocks.getProviderConnections.mockResolvedValue([stale]);
    mocks.getProviderConnectionById.mockResolvedValue(relocked);
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage());

    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(false);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("keeps the connection unavailable when a failure was recorded on another model during the fetch", async () => {
    const stale = lockedConnection();
    const latest = lockedConnection({
      errorCode: 403,
      [`modelLockCode_${MODEL}`]: 429,
      modelLock_other: LOCK_UNTIL,
      modelLockCode_other: 403,
    });
    mocks.getProviderConnections.mockResolvedValue([stale]);
    mocks.getProviderConnectionById.mockResolvedValue(latest);
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage());

    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(true);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("claude-1", {
      [`modelLock_${MODEL}`]: null,
      [`modelLockCode_${MODEL}`]: null,
    });
  });

  it("skips non-OAuth Claude connections", async () => {
    mocks.getProviderConnections.mockResolvedValue([lockedConnection({ authType: "apikey", accessToken: null, apiKey: "sk-ant" })]);

    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(false);
    expect(mocks.getClaudeUsage).not.toHaveBeenCalled();
  });

  it("fails open when the probe throws", async () => {
    mocks.getProviderConnections.mockResolvedValue([lockedConnection()]);
    mocks.getClaudeUsage.mockRejectedValue(new Error("network down"));

    const { recoverClaudeRateLimitLocks } = await import("@/sse/services/claudeQuotaRecovery.js");

    await expect(recoverClaudeRateLimitLocks("claude", MODEL)).resolves.toBe(false);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });

  it("retries account selection after clearing the stale lock", async () => {
    const locked = lockedConnection();
    mocks.getProviderConnections
      .mockResolvedValueOnce([locked])
      .mockResolvedValueOnce([locked])
      .mockResolvedValue([clearedConnection(locked)]);
    mocks.getProviderConnectionById.mockResolvedValue(locked);
    mocks.getClaudeUsage.mockResolvedValue(healthyUsage());

    const { getProviderCredentials } = await import("@/sse/services/auth.js");
    const credentials = await getProviderCredentials("cc", null, MODEL);

    expect(credentials).toMatchObject({ connectionId: "claude-1", availableAccountCount: 1 });
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("claude-1", expect.objectContaining({
      testStatus: "active",
    }));
  });
});

describe("Claude reset grant route", () => {
  beforeEach(() => {
    mocks.getClaudeUsage.mockResolvedValue({ resetCredits: { grants: [{ id: "g1", resetsLeft: 1 }] } });
  });

  it("clears local model locks after a successful reset grant consume", async () => {
    const locked = lockedConnection();
    mocks.getProviderConnectionById.mockResolvedValue(locked);
    mocks.consumeClaudeResetGrant.mockResolvedValue({ ok: true, status: 200, result: "reset", resetsLeft: 0 });

    const { POST } = await import("@/app/api/usage/[connectionId]/claude-reset/route.js");
    const req = new Request("http://localhost/api/usage/claude-1/claude-reset", {
      method: "POST",
      body: JSON.stringify({ grantId: "g1" }),
      headers: { "Content-Type": "application/json" },
    });

    const res = await POST(req, { params: Promise.resolve({ connectionId: "claude-1" }) });
    expect(res.status).toBe(200);
    expect(mocks.updateProviderConnection).toHaveBeenCalledWith("claude-1", expect.objectContaining({
      testStatus: "active",
      [`modelLock_${MODEL}`]: null,
    }));
  });

  it("does not clear locks when reset grant consume fails", async () => {
    mocks.getProviderConnectionById.mockResolvedValue(lockedConnection());
    mocks.consumeClaudeResetGrant.mockResolvedValue({ ok: false, status: 409, result: "denied", reason: "not_eligible" });

    const { POST } = await import("@/app/api/usage/[connectionId]/claude-reset/route.js");
    const req = new Request("http://localhost/api/usage/claude-1/claude-reset", {
      method: "POST",
      body: JSON.stringify({ grantId: "g1" }),
      headers: { "Content-Type": "application/json" },
    });

    const res = await POST(req, { params: Promise.resolve({ connectionId: "claude-1" }) });
    expect(res.status).toBe(409);
    expect(mocks.updateProviderConnection).not.toHaveBeenCalled();
  });
});
