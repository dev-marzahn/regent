import { EventEmitter } from "node:events";
import os from "node:os";
import { PassThrough } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createTempDataDir } from "./helpers/libSharedDb.js";

const ADDRESS = "https://new-tunnel.trycloudflare.com";
const FAKE_PID = 99_000_001;
const LINUX_BINARY = Buffer.concat([Buffer.from("7f454c46", "hex"), Buffer.alloc(1024 * 1024)]);

const fx = vi.hoisted(() => ({ settings: {}, spawn: null, download: null }));

vi.mock("@/lib/localDb", () => ({
  getSettings: async () => ({ ...fx.settings }),
  updateSettings: async (changes) => Object.assign(fx.settings, changes),
}));
vi.mock("@/lib/tunnel/shared/dnsResolver.js", () => ({ resolveDns: async () => true }));
vi.mock("child_process", () => ({ spawn: () => fx.spawn(), execSync: vi.fn() }));
vi.mock("https", () => ({
  default: {
    get: (_url, onResponse) => {
      onResponse(fx.download);
      return new EventEmitter();
    },
  },
}));

function startFakeCloudflared() {
  const child = Object.assign(new EventEmitter(), {
    pid: FAKE_PID,
    stdout: new EventEmitter(),
    stderr: new EventEmitter(),
  });
  setImmediate(() => child.stderr.emit("data", Buffer.from(ADDRESS)));
  return child;
}

const finishDownload = () => fx.download.end(LINUX_BINARY);

let dataDir;
let manager;
let stopProcess;

beforeEach(async () => {
  dataDir = createTempDataDir("regent-tunnel-download-");
  Object.assign(fx, {
    settings: { tunnelEnabled: false },
    spawn: vi.fn(startFakeCloudflared),
    download: Object.assign(new PassThrough(), { statusCode: 200, headers: {} }),
  });
  vi.resetModules();
  vi.spyOn(os, "platform").mockReturnValue("linux");
  stopProcess = vi.spyOn(process, "kill").mockReturnValue(true);
  for (const level of ["log", "error"]) vi.spyOn(console, level).mockReturnValue();
  vi.stubGlobal("fetch", async () => ({ ok: true }));
  manager = await import("../../src/lib/tunnel/cloudflare/manager.js");
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  dataDir.restore();
});

describe("a tunnel turned off while cloudflared is being downloaded", () => {
  let turnedOffStart;

  beforeEach(async () => {
    turnedOffStart = manager.enableTunnel().then(
      () => "started",
      (error) => error.message,
    );
    await manager.disableTunnel();
  });

  it("stays off once the download ends", async () => {
    finishDownload();

    expect(await turnedOffStart).toBe("tunnel cancelled");
    expect(fx.spawn).not.toHaveBeenCalled();
    expect(await manager.getTunnelStatus()).toMatchObject({
      enabled: false,
      settingsEnabled: false,
      tunnelUrl: "",
      running: false,
    });
  });

  it("starts one cloudflared when turned on again after the download", async () => {
    finishDownload();
    await turnedOffStart;
    await manager.enableTunnel();

    expect(fx.spawn).toHaveBeenCalledOnce();
    expect(await manager.getTunnelStatus()).toMatchObject({ enabled: true, tunnelUrl: ADDRESS });
  });

  it("starts one cloudflared when turned on again during the download", async () => {
    const newStart = manager.enableTunnel();
    finishDownload();

    expect(await turnedOffStart).toContain("The tunnel was stopped or replaced");
    expect(manager.isTunnelReconnecting()).toBe(true);
    expect((await newStart).tunnel).toMatchObject({ success: true, tunnelUrl: ADDRESS });
    expect(fx.spawn).toHaveBeenCalledOnce();
    expect(stopProcess).not.toHaveBeenCalled();
    expect(await manager.getTunnelStatus()).toMatchObject({ enabled: true, tunnelUrl: ADDRESS });
  });
});
