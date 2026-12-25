import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const LONGEST_ACCEPTABLE_BLOCK_MS = 10000;
const hungCli = vi.hoisted(() => ({ blockedForMs: 0 }));

vi.mock("child_process", async (importActual) => ({
  ...(await importActual()),
  execSync: (_command, options) => {
    hungCli.blockedForMs += options.timeout ?? Infinity;
    throw new Error("spawnSync /bin/sh ETIMEDOUT");
  },
}));

describe("resetting the Tailscale funnel", () => {
  let dataDir;

  beforeEach(() => {
    hungCli.blockedForMs = 0;
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-funnel-reset-"));
    fs.mkdirSync(path.join(dataDir, "bin"));
    fs.writeFileSync(path.join(dataDir, "bin", "tailscale"), "");
    vi.stubEnv("DATA_DIR", dataDir);
    vi.resetModules();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it("gives up on a hung tailscaled and logs that the reset failed", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { stopFunnel } = await import("../../src/lib/tunnel/tailscale/tailscale.js");

    stopFunnel();

    expect(hungCli.blockedForMs).toBeGreaterThan(0);
    expect(hungCli.blockedForMs).toBeLessThanOrEqual(LONGEST_ACCEPTABLE_BLOCK_MS);
    expect(log).toHaveBeenCalledWith(expect.stringContaining("funnel reset failed"));
  });
});
