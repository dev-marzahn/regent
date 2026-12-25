import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createTempDataDir } from "./helpers/libSharedDb.js";

const STARTUP_MS = 3000;
const WATCHDOG_MS = 60_000;
const COOLDOWN_MS = 120_000;
const ENABLE_ANSWER_MS = 10_000;

const fx = vi.hoisted(() => ({
  settings: {},
  started: [],
  running: false,
  onExit: null,
  checkInternet: null,
  answerHealthCheck: null,
}));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ ...fx.settings }),
  updateSettings: async (changes) => Object.assign(fx.settings, changes),
  getApiKeys: async () => [],
  cleanupProviderConnections: async () => {},
}));
vi.mock("@/lib/tunnel/cloudflare/cloudflared.js", () => ({
  ensureCloudflared: async () => {},
  getDownloadStatus: () => ({}),
  isCloudflaredRunning: () => fx.running,
  setUnexpectedExitHandler: (handler) => {
    fx.onExit = handler;
  },
  spawnQuickTunnel: async () => {
    const tunnelUrl = `https://start-${fx.started.length + 1}.trycloudflare.com`;
    fx.started.push(tunnelUrl);
    fx.running = true;
    return { tunnelUrl };
  },
  killCloudflared: () => {
    fx.running = false;
    return true;
  },
}));
vi.mock("@/lib/tunnel/shared/internetCheck.js", () => ({
  checkInternet: () => fx.checkInternet(),
}));
vi.mock("@/lib/tunnel/shared/dnsResolver.js", () => ({ resolveDns: async () => true }));
vi.mock("@/mitm/manager", () => ({ initDbHooks: vi.fn(), removeAllDNSEntriesSync: vi.fn() }));
vi.mock("@/lib/mitmAliasCache", () => ({ syncToJson: vi.fn() }));
vi.mock("@/lib/mcp/stdioSseBridge", () => ({ killAllBridges: vi.fn() }));
vi.mock("@/lib/updates/service.js", () => ({ startUpdateChecks: vi.fn() }));
vi.mock("@/sse/services/backgroundTokenRefresh.js", () => ({
  startBackgroundTokenRefresh: vi.fn(),
}));

const pass = (ms) => vi.advanceTimersByTimeAsync(ms);
const settle = () => pass(0);

async function dropTunnel() {
  fx.running = false;
  fx.onExit();
  await settle();
}

async function startRegent() {
  const { initializeApp } = await import("../../src/shared/services/initializeApp.js");
  await initializeApp();
  await pass(STARTUP_MS);
}

async function turnOnInDashboard() {
  const { POST } = await import("../../src/app/api/tunnel/enable/route.js");
  const answer = POST().then(async (response) => ({
    status: response.status,
    body: await response.json(),
  }));
  await settle();
  return { answer };
}

async function bringBackAtStartup() {
  fx.settings.tunnelEnabled = true;
  await startRegent();
}

async function turnOff() {
  const { POST } = await import("../../src/app/api/tunnel/disable/route.js");
  expect((await POST()).status).toBe(200);
}

const waysToStart = [
  ["turned on in the dashboard", turnOnInDashboard],
  ["brought back by Regent", bringBackAtStartup],
];

let dataDir;

beforeEach(() => {
  dataDir = createTempDataDir("regent-tunnel-drop-");
  vi.resetModules();
  vi.useFakeTimers();
  for (const level of ["log", "warn", "error"]) vi.spyOn(console, level).mockReturnValue();
  delete global.__appSingleton;
  Object.assign(fx, {
    settings: { tunnelEnabled: false, requireLogin: true, password: "hash", requireApiKey: true },
    started: [],
    running: false,
    onExit: null,
    checkInternet: async () => true,
    answerHealthCheck: async () => ({ ok: false }),
  });
  vi.stubGlobal(
    "fetch",
    vi.fn(() => fx.answerHealthCheck()),
  );
});

afterEach(() => {
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  dataDir.restore();
});

describe.each(waysToStart)("a tunnel %s that drops before its address answers", (_, start) => {
  it("starts again at once and the dead address is no longer asked", async () => {
    await start();
    await dropTunnel();
    expect(fx.started).toHaveLength(2);

    fetch.mockClear();
    await pass(ENABLE_ANSWER_MS);
    const asked = new Set(fetch.mock.calls.map(([url]) => url));
    expect([...asked]).toEqual(["https://start-2.trycloudflare.com/api/health"]);
    const { isTunnelReconnecting } = await import("@/lib/tunnel");
    expect(isTunnelReconnecting()).toBe(true);
  });

  it("waits for the watchdog when it drops again within 2 minutes", async () => {
    await start();
    await dropTunnel();
    await pass(ENABLE_ANSWER_MS);
    await dropTunnel();
    expect(fx.started).toHaveLength(2);

    await pass(WATCHDOG_MS);
    expect(fx.started).toHaveLength(3);

    await pass(COOLDOWN_MS - WATCHDOG_MS);
    await dropTunnel();
    expect(fx.started).toHaveLength(4);
  });

  it("stays off when turned off during the wait", async () => {
    await start();
    await turnOff();
    await pass(5 * WATCHDOG_MS);

    expect(fx.started).toHaveLength(1);
    expect(fx.settings.tunnelEnabled).toBe(false);
  });

  it("stays off when turned off while the restart is on its way", async () => {
    await start();
    const internet = Promise.withResolvers();
    fx.checkInternet = () => internet.promise;
    await dropTunnel();
    await turnOff();
    internet.resolve(true);
    await pass(5 * WATCHDOG_MS);

    expect(fx.started).toHaveLength(1);
    expect(fx.settings.tunnelEnabled).toBe(false);
  });

  it("stays off while a setting is unsafe", async () => {
    await start();
    fx.settings.requireApiKey = false;
    await dropTunnel();
    await pass(5 * WATCHDOG_MS);

    expect(fx.started).toHaveLength(1);
  });
});

describe("the enable request of a tunnel that drops", () => {
  const refusal = {
    status: 500,
    body: { error: expect.stringContaining("The tunnel was stopped or replaced") },
  };

  it("fails when the drop comes before the address answers", async () => {
    const { answer } = await turnOnInDashboard();
    await dropTunnel();
    await pass(ENABLE_ANSWER_MS);

    expect(await answer).toEqual(refusal);
  });

  it("fails when the drop comes after the address answered", async () => {
    fx.answerHealthCheck = async () => ({ ok: true });
    const { answer } = await turnOnInDashboard();
    await dropTunnel();
    await pass(ENABLE_ANSWER_MS);

    expect(await answer).toEqual(refusal);
    expect(fx.started).toHaveLength(2);
  });

  it("leaves the restarted tunnel alone when it was checking the one that dropped", async () => {
    fx.answerHealthCheck = async () => ({ ok: true });
    await turnOnInDashboard();
    await pass(ENABLE_ANSWER_MS);
    const health = Promise.withResolvers();
    fx.answerHealthCheck = () => health.promise;
    const { answer } = await turnOnInDashboard();
    await dropTunnel();
    health.resolve({ ok: false });
    await pass(ENABLE_ANSWER_MS);

    expect(await answer).toEqual(refusal);
    expect(fx.started).toHaveLength(2);
    expect(fx.running).toBe(true);
  });
});

describe("two overlapping starts of one tunnel", () => {
  const failed = (reason) => ({ status: 500, body: { error: expect.stringContaining(reason) } });

  it("both fail when the tunnel they share drops", async () => {
    fx.answerHealthCheck = async () => ({ ok: true });
    const older = await turnOnInDashboard();
    const newer = await turnOnInDashboard();
    expect(fx.started).toHaveLength(1);
    await dropTunnel();
    await pass(ENABLE_ANSWER_MS);

    expect(await older.answer).toEqual(failed("The tunnel was stopped or replaced"));
    expect(await newer.answer).toEqual(failed("The tunnel was stopped or replaced"));
    expect(fx.started).toHaveLength(2);
  });

  it("both stop asking the dead address when it drops", async () => {
    await bringBackAtStartup();
    const health = Promise.withResolvers();
    fx.answerHealthCheck = () => health.promise;
    await turnOnInDashboard();
    expect(fx.started).toHaveLength(1);
    await dropTunnel();
    health.resolve({ ok: false });
    await settle();

    fetch.mockClear();
    await pass(ENABLE_ANSWER_MS);
    const asked = new Set(fetch.mock.calls.map(([url]) => url));
    expect([...asked]).toEqual(["https://start-2.trycloudflare.com/api/health"]);
  });

  it("fail the older one when the newer one replaces its tunnel", async () => {
    fx.answerHealthCheck = async () => ({ ok: true });
    const older = await turnOnInDashboard();
    fx.answerHealthCheck = async () => ({ ok: false });
    await turnOnInDashboard();
    expect(fx.started).toHaveLength(2);
    await pass(ENABLE_ANSWER_MS);

    expect(await older.answer).toEqual(failed("The tunnel was stopped or replaced"));
  });

  it("both fail when the tunnel is turned off", async () => {
    fx.answerHealthCheck = async () => ({ ok: true });
    const older = await turnOnInDashboard();
    const newer = await turnOnInDashboard();
    await turnOff();
    await pass(ENABLE_ANSWER_MS);

    expect(await older.answer).toEqual(failed("tunnel cancelled"));
    expect(await newer.answer).toEqual(failed("tunnel cancelled"));
    expect(fx.settings.tunnelEnabled).toBe(false);
  });
});
