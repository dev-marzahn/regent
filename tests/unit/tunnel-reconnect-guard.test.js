import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const STARTUP_MS = 3000;
const WATCHDOG_MS = 60000;
const SAFE_SETTINGS = {
  tunnelEnabled: true,
  tailscaleEnabled: true,
  requireLogin: true,
  password: "hash",
  requireApiKey: true,
};

const fx = vi.hoisted(() => ({
  settings: {},
  cloudflaredRunning: false,
  funnelRunning: false,
  funnelSeenRunning: false,
  daemonAlive: false,
  onCloudflaredExit: null,
  cloudflareService: null,
  tailscaleService: null,
}));
const tunnels = vi.hoisted(() => ({
  enableTunnel: vi.fn(),
  enableTailscale: vi.fn(),
  startFunnel: vi.fn(),
}));
const stops = vi.hoisted(() => ({ killCloudflared: vi.fn(), stopFunnel: vi.fn() }));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => fx.settings,
  updateSettings: vi.fn(),
  getApiKeys: async () => [],
  cleanupProviderConnections: async () => {},
}));
vi.mock("@/lib/tunnel/tailscale/tailscale.js", () => ({ stopFunnel: stops.stopFunnel }));
vi.mock("@/lib/tunnel", async (importActual) => ({
  ...tunnels,
  killCloudflared: stops.killCloudflared,
  stopFunnel: (await importActual()).stopFunnel,
  getTunnelService: () => fx.cloudflareService,
  getTailscaleService: () => fx.tailscaleService,
  setTunnelUnexpectedExitCallback: (callback) => {
    fx.onCloudflaredExit = callback;
  },
  ensureCloudflared: async () => {},
  isCloudflaredRunning: () => fx.cloudflaredRunning,
  isTailscaleRunning: () => {
    const lastProbe = fx.funnelSeenRunning;
    fx.funnelSeenRunning = fx.funnelRunning;
    return lastProbe;
  },
  isTailscaleRunningStrict: async () => {
    fx.funnelSeenRunning = fx.funnelRunning;
    return fx.funnelRunning;
  },
  isDaemonAlive: () => fx.daemonAlive,
  checkInternet: async () => true,
  RESTART_COOLDOWN_MS: 120000,
  NETWORK_SETTLE_MS: 2500,
  WATCHDOG_INTERVAL_MS: 60000,
  NETWORK_CHECK_INTERVAL_MS: 5000,
  VIRTUAL_IFACE_REGEX: /^utun/,
}));
vi.mock("@/mitm/manager", () => ({ initDbHooks: vi.fn(), removeAllDNSEntriesSync: vi.fn() }));
vi.mock("@/lib/mitmAliasCache", () => ({ syncToJson: vi.fn() }));
vi.mock("@/lib/mcp/stdioSseBridge", () => ({ killAllBridges: vi.fn() }));
vi.mock("@/lib/updates/service.js", () => ({ startUpdateChecks: vi.fn() }));
vi.mock("@/sse/services/backgroundTokenRefresh.js", () => ({
  startBackgroundTokenRefresh: vi.fn(),
}));

const service = () => ({
  cancelToken: { cancelled: false },
  spawnInProgress: false,
  lastRestartAt: 0,
  activeLocalPort: null,
});

const staysOffLines = () =>
  console.log.mock.calls.map(([line]) => line).filter((line) => line.includes("stays off"));

async function startApp() {
  const { initializeApp } = await import("../../src/shared/services/initializeApp.js");
  await initializeApp();
  await vi.advanceTimersByTimeAsync(STARTUP_MS);
}

function expectNothingStarted() {
  for (const start of Object.values(tunnels)) expect(start).not.toHaveBeenCalled();
}

describe("tunnels coming back after a restart or a drop", () => {
  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    vi.useFakeTimers();
    vi.spyOn(console, "log").mockImplementation(() => {});
    delete global.__appSingleton;
    Object.assign(fx, {
      settings: { ...SAFE_SETTINGS },
      cloudflaredRunning: false,
      funnelRunning: false,
      funnelSeenRunning: false,
      daemonAlive: false,
      cloudflareService: { ...service(), lastDropRestartAt: 0 },
      tailscaleService: service(),
    });
    tunnels.enableTunnel.mockImplementation(async () => {
      fx.cloudflaredRunning = true;
    });
    tunnels.enableTailscale.mockImplementation(async () => {
      fx.funnelRunning = true;
    });
    tunnels.startFunnel.mockImplementation(async () => {
      fx.funnelRunning = true;
    });
    stops.killCloudflared.mockImplementation(() => {
      fx.cloudflaredRunning = false;
    });
    stops.stopFunnel.mockImplementation(() => {
      fx.funnelRunning = false;
    });
  });

  afterEach(() => {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it.each([
    ["login is off", { requireLogin: false }, "Require login"],
    ["no password is stored", { password: undefined }, "default dashboard password"],
    ["the API key requirement is off", { requireApiKey: false }, "Require API key"],
  ])("keeps both off while %s and logs the reason once for each", async (_, unsafe, reason) => {
    Object.assign(fx.settings, unsafe);
    await startApp();
    await vi.advanceTimersByTimeAsync(5 * WATCHDOG_MS);
    fx.onCloudflaredExit();
    await vi.advanceTimersByTimeAsync(0);

    expectNothingStarted();
    expect(staysOffLines()).toEqual([
      expect.stringMatching(new RegExp(`^\\[Tunnel\\].*${reason}`)),
      expect.stringMatching(new RegExp(`^\\[Tailscale\\].*${reason}`)),
    ]);
  });

  it("does not re-establish a dropped funnel while the API key requirement is off", async () => {
    await startApp();
    vi.clearAllMocks();
    Object.assign(fx, { funnelRunning: false, daemonAlive: true });
    fx.tailscaleService.activeLocalPort = 20128;
    fx.settings.requireApiKey = false;
    await vi.advanceTimersByTimeAsync(2 * WATCHDOG_MS);
    expectNothingStarted();

    fx.settings.requireApiKey = true;
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS);
    expect(tunnels.startFunnel).toHaveBeenCalledWith(20128);
  });

  it("brings both back at startup and after a drop while the settings are safe", async () => {
    await startApp();
    expect(tunnels.enableTunnel).toHaveBeenCalledTimes(1);
    expect(tunnels.enableTailscale).toHaveBeenCalledTimes(1);

    Object.assign(fx, { cloudflaredRunning: false, funnelRunning: false });
    fx.onCloudflaredExit();
    await vi.advanceTimersByTimeAsync(3 * WATCHDOG_MS);
    expect(tunnels.enableTunnel).toHaveBeenCalledTimes(2);
    expect(tunnels.enableTailscale).toHaveBeenCalledTimes(2);
    expect(staysOffLines()).toEqual([]);
  });

  it.each([
    ["login is off", { requireLogin: false }],
    ["no password is stored", { password: undefined }],
    ["the API key requirement is off", { requireApiKey: false }],
  ])("takes down both when they outlived the last run and %s", async (_, unsafe) => {
    Object.assign(fx, { cloudflaredRunning: true, funnelRunning: true });
    Object.assign(fx.settings, unsafe);
    await startApp();
    expect(fx).toMatchObject({ cloudflaredRunning: false, funnelRunning: false });

    await vi.advanceTimersByTimeAsync(5 * WATCHDOG_MS);
    expectNothingStarted();
    expect(staysOffLines()).toHaveLength(2);

    fx.settings = { ...SAFE_SETTINGS };
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS);
    expect(fx).toMatchObject({ cloudflaredRunning: true, funnelRunning: true });
  });

  it("takes down a leftover funnel that the startup probe missed", async () => {
    fx.settings.requireApiKey = false;
    await startApp();
    fx.funnelRunning = true;
    await vi.advanceTimersByTimeAsync(2 * WATCHDOG_MS);

    expect(fx.funnelRunning).toBe(false);
    expect(staysOffLines()).toHaveLength(2);
  });

  it("leaves both running when they outlived the last run and the settings are safe", async () => {
    Object.assign(fx, { cloudflaredRunning: true, funnelRunning: true });
    await startApp();
    await vi.advanceTimersByTimeAsync(2 * WATCHDOG_MS);

    expectNothingStarted();
    for (const stop of Object.values(stops)) expect(stop).not.toHaveBeenCalled();
  });

  it("logs the reason again when a tunnel that ran in between drops", async () => {
    fx.settings.requireApiKey = false;
    await startApp();
    fx.settings.requireApiKey = true;
    await vi.advanceTimersByTimeAsync(WATCHDOG_MS);
    expect(fx).toMatchObject({ cloudflaredRunning: true, funnelRunning: true });

    Object.assign(fx, { cloudflaredRunning: false, funnelRunning: false });
    fx.settings.requireApiKey = false;
    await vi.advanceTimersByTimeAsync(3 * WATCHDOG_MS);
    expect(staysOffLines()).toHaveLength(4);
  });

  it("logs the reason once when a second copy of the module gets the exit", async () => {
    fx.settings.requireApiKey = false;
    await startApp();
    vi.resetModules();
    await startApp();
    fx.onCloudflaredExit();
    await vi.advanceTimersByTimeAsync(0);

    expect(staysOffLines()).toHaveLength(2);
  });
});
