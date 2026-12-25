import { DATA_DIR } from "@/lib/dataDir.js";
import cloudflaredProcess from "../../../../cli/src/cli/utils/cloudflaredProcess.js";
import launcherProcess from "../../../../cli/src/cli/utils/launcherProcess.js";
import { loadPid } from "./pid.js";

const { identifyCloudflared } = cloudflaredProcess;
const { isPidAlive, parsePid } = launcherProcess;
const REMEMBERED_MS = { cloudflared: 30_000, "not-cloudflared": 30_000, unknown: 5_000 };

let lastCheck = { pid: null, identity: null, expiresAt: 0 };

export function isStoredCloudflaredRunning() {
  const pid = parsePid(loadPid());
  if (!pid || !isPidAlive(pid)) return false;
  if (lastCheck.pid !== pid || performance.now() >= lastCheck.expiresAt) {
    const identity = identifyCloudflared(pid, DATA_DIR);
    lastCheck = { pid, identity, expiresAt: performance.now() + REMEMBERED_MS[identity] };
  }
  return lastCheck.identity === "cloudflared";
}

export function stopStoredCloudflared() {
  const pid = parsePid(loadPid());
  if (!pid) return true;
  const identity = identifyCloudflared(pid, DATA_DIR);
  if (identity === "unknown") return false;
  return identity === "not-cloudflared" || stopProcess(pid);
}

export function stopProcess(pid) {
  try {
    process.kill(pid);
    return true;
  } catch (error) {
    return error.code === "ESRCH";
  }
}
