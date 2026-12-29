import fs from "node:fs";
import path from "node:path";
import { setImmediate as nextTurn } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createTempDataDir } from "./helpers/libSharedDb.js";

const STARTUP_MS = 8_000;
const RESTART_MS = STARTUP_MS + 100;
const RUNS_UNTIL_ITS_FILE_IS_REMOVED = 'while [ -e "$0" ]; do sleep 0.02; done';

let dataDir;
let headroom;

beforeEach(async () => {
  dataDir = createTempDataDir("regent-headroom-");
  installHeadroom(RUNS_UNTIL_ITS_FILE_IS_REMOVED);
  vi.resetModules();
  vi.doMock("@/lib/headroom/detect.js", async (importActual) => ({
    ...(await importActual()),
    findHeadroomBinary: async () => binary(),
  }));
  headroom = await import("@/lib/headroom/process.js");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
});

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.doUnmock("@/lib/headroom/detect.js");
  dataDir.restore();
});

const binary = () => path.join(dataDir.tempDir, "headroom-stub");
const pidFile = () => path.join(dataDir.tempDir, "headroom", "proxy.pid");
const savedPid = () => Number(fs.readFileSync(pidFile(), "utf8"));

function installHeadroom(script) {
  fs.writeFileSync(binary(), `#!/bin/sh\n${script}\n`, { mode: 0o755 });
}

async function startProxy() {
  const starting = headroom.startHeadroomProxy();
  await vi.advanceTimersByTimeAsync(STARTUP_MS);
  return (await starting).pid;
}

async function exitOf(pid) {
  while (headroom.isPidAlive(pid)) await nextTurn();
}

describe.skipIf(process.platform === "win32")("a Headroom proxy that Regent started", () => {
  it.each([
    ["by itself", () => fs.rmSync(binary())],
    ["through Stop", () => headroom.stopHeadroomProxy()],
    ["through Restart", () => headroom.restartHeadroomProxy()],
  ])("leaves Regent's other files open when it stops %s", async (_, stop) => {
    const pid = await startProxy();
    const otherFile = fs.openSync(path.join(dataDir.tempDir, "other"), "w");

    const stopping = stop();
    await exitOf(pid);
    await vi.advanceTimersByTimeAsync(RESTART_MS);
    await stopping;

    expect(() => fs.closeSync(otherFile)).not.toThrow();
  });

  it("answers EARLY_EXIT and closes its log once when it exits during startup", async () => {
    installHeadroom("exit 3");
    const open = vi.spyOn(fs, "openSync");
    const close = vi.spyOn(fs, "closeSync");

    await expect(headroom.startHeadroomProxy()).rejects.toMatchObject({ code: "EARLY_EXIT" });

    const [{ value: log }] = open.mock.results;
    expect(close.mock.calls).toEqual([[log]]);
  });

  it("removes its saved pid when it stops by itself", async () => {
    const pid = await startProxy();
    expect(savedPid()).toBe(pid);

    fs.rmSync(binary());
    await exitOf(pid);

    expect(fs.existsSync(pidFile())).toBe(false);
  });

  it("keeps a newer proxy's saved pid when only the forced kill ends it", async () => {
    const older = await startProxy();
    process.kill(older, "SIGSTOP");
    headroom.stopHeadroomProxy();
    const newer = await startProxy();
    await exitOf(older);

    expect(savedPid()).toBe(newer);
  });

  it("keeps the proxy that a Start brought up while Restart was waiting", async () => {
    const older = await startProxy();
    const restarting = headroom.restartHeadroomProxy();
    await exitOf(older);
    const newer = await startProxy();

    await vi.advanceTimersByTimeAsync(RESTART_MS);
    expect(await restarting).toEqual({ pid: newer, alreadyRunning: true });
    expect(savedPid()).toBe(newer);
  });
});
