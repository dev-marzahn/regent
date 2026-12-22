import { EventEmitter } from "node:events";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createTempDataDir } from "./helpers/libSharedDb.js";

function seedFakeCloudflaredBinary(dataDir) {
  const binDir = path.join(dataDir, "bin");
  fs.mkdirSync(binDir, { recursive: true });
  const binName = os.platform() === "win32" ? "cloudflared.exe" : "cloudflared";
  const binPath = path.join(binDir, binName);
  const buf = Buffer.alloc(1024 * 1024);
  if (os.platform() === "win32") {
    buf.write("4d5a", 0, "hex");
  } else if (os.platform() === "darwin") {
    buf.write("cffaedfe", 0, "hex");
  } else {
    buf.write("7f454c46", 0, "hex");
  }
  fs.writeFileSync(binPath, buf);
}

function createFakeChild(pid) {
  const child = new EventEmitter();
  child.pid = pid;
  child.stdout = new EventEmitter();
  child.stderr = new EventEmitter();
  child.kill = vi.fn();
  return child;
}

describe("cloudflared PID store and child exit ownership", () => {
  let tempDirHandle;

  beforeEach(() => {
    tempDirHandle = createTempDataDir("regent-tunnel-pid-");
    vi.resetModules();
  });

  afterEach(() => {
    vi.doUnmock("child_process");
    vi.restoreAllMocks();
    tempDirHandle?.restore();
  });

  it("does not let an old child clear its successor PID", async () => {
    const { clearPid, loadPid, savePid } = await import("../../src/lib/tunnel/cloudflare/pid.js");

    savePid(100);
    savePid(200);
    clearPid(100);

    expect(loadPid()).toBe(200);

    clearPid(200);
    expect(loadPid()).toBeNull();
  });

  it("quick tunnel exit clears only its own PID and active process reference", async () => {
    seedFakeCloudflaredBinary(tempDirHandle.tempDir);
    const child1 = createFakeChild(1001);
    const child2 = createFakeChild(2002);
    const spawnMock = vi.fn().mockReturnValueOnce(child1).mockReturnValueOnce(child2);
    const killProcess = vi.spyOn(process, "kill").mockReturnValue(true);

    vi.doMock("child_process", () => ({
      spawn: spawnMock,
      execSync: vi.fn(),
    }));

    const { killCloudflared, spawnQuickTunnel } =
      await import("../../src/lib/tunnel/cloudflare/cloudflared.js");
    const { loadPid } = await import("../../src/lib/tunnel/cloudflare/pid.js");

    const p1 = spawnQuickTunnel(20128);
    await new Promise((resolve) => setImmediate(resolve));
    child1.stderr.emit("data", Buffer.from("https://first-hop.trycloudflare.com\n"));
    await p1;
    expect(loadPid()).toBe(1001);

    const p2 = spawnQuickTunnel(20128);
    await new Promise((resolve) => setImmediate(resolve));
    child2.stderr.emit("data", Buffer.from("https://second-hop.trycloudflare.com\n"));
    await p2;
    expect(loadPid()).toBe(2002);

    child1.emit("exit", 0, null);
    expect(loadPid()).toBe(2002);

    killCloudflared();
    expect(child2.kill).toHaveBeenCalledOnce();
    expect(child1.kill).not.toHaveBeenCalled();
    expect(killProcess).toHaveBeenCalledExactlyOnceWith(2002);
    expect(loadPid()).toBeNull();
  });

  it("token tunnel exit clears only its own PID and active process reference", async () => {
    seedFakeCloudflaredBinary(tempDirHandle.tempDir);
    const child1 = createFakeChild(3003);
    const child2 = createFakeChild(4004);
    const spawnMock = vi.fn().mockReturnValueOnce(child1).mockReturnValueOnce(child2);

    vi.doMock("child_process", () => ({
      spawn: spawnMock,
      execSync: vi.fn(),
    }));

    const { spawnCloudflared } = await import("../../src/lib/tunnel/cloudflare/cloudflared.js");
    const { loadPid } = await import("../../src/lib/tunnel/cloudflare/pid.js");

    const p1 = spawnCloudflared("tok-1");
    await new Promise((resolve) => setImmediate(resolve));
    child1.stderr.emit("data", Buffer.from("Registered tunnel connection\n".repeat(4)));
    await p1;
    expect(loadPid()).toBe(3003);

    const p2 = spawnCloudflared("tok-2");
    await new Promise((resolve) => setImmediate(resolve));
    child2.stderr.emit("data", Buffer.from("Registered tunnel connection\n".repeat(4)));
    await p2;
    expect(loadPid()).toBe(4004);

    child1.emit("exit", 0, null);
    expect(loadPid()).toBe(4004);

    child2.emit("exit", 0, null);
    expect(loadPid()).toBeNull();
  });
});
