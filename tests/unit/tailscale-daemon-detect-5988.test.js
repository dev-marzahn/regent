import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

describe.skipIf(process.platform !== "linux")("tailscale daemon detection", () => {
  let dataDir;
  let tailscale;

  beforeEach(async () => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-ts-detect-"));
    vi.stubEnv("DATA_DIR", dataDir);
    vi.resetModules();
    tailscale = await import("../../src/lib/tunnel/tailscale/tailscale.js");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("reports no daemon when nothing runs on the custom socket", () => {
    expect(tailscale.isDaemonAlive()).toBe(false);
  });

  it.each(["userspace-networking", "tun"])("detects a running %s daemon", async mode => {
    const args = ["-c", "read -r stop", "tailscaled", `--socket=${tailscale.TAILSCALE_SOCKET}`];
    if (mode === "userspace-networking") args.push("--tun=userspace-networking");
    const daemon = spawn("/bin/sh", args);
    const closed = once(daemon, "close");
    try {
      await once(daemon, "spawn");
      expect(tailscale.isDaemonAlive()).toBe(true);
    } finally {
      daemon.stdin.end();
      await closed;
    }
    expect(tailscale.isDaemonAlive()).toBe(false);
  });
});
