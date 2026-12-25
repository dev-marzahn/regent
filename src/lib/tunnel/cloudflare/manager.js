import { loadState, saveState, generateShortId } from "../shared/state.js";
import { ensureCloudflared, spawnQuickTunnel, killCloudflared, isCloudflaredRunning, setUnexpectedExitHandler } from "./cloudflared.js";
import { waitForHealth, probeUrlAlive } from "./healthCheck.js";
import { getSettings, updateSettings } from "@/lib/localDb";

const svc = {
  cancelToken: { cancelled: false },
  spawnInProgress: false,
  lastRestartAt: 0,
  lastDropRestartAt: 0,
  tunnelGeneration: 0,
  activeLocalPort: null,
};

export function getTunnelService() { return svc; }
export function isTunnelManuallyDisabled() { return svc.cancelToken.cancelled; }
export function isTunnelReconnecting() { return svc.spawnInProgress; }

let onUnexpectedExit = null;
export function setTunnelUnexpectedExitCallback(cb) { onUnexpectedExit = cb; }

export async function enableTunnel(localPort = 20128) {
  console.log(`[Tunnel] enable start (port=${localPort})`);
  svc.cancelToken = { cancelled: false };
  svc.activeLocalPort = localPort;
  svc.spawnInProgress = true;
  const token = svc.cancelToken;
  let ourGeneration = svc.tunnelGeneration;
  const throwIfStopped = () => {
    if (isTunnelManuallyDisabled()) throw new Error("tunnel cancelled");
    if (svc.tunnelGeneration !== ourGeneration) throw new Error("The tunnel was stopped or replaced while it was starting.");
  };

  try {
    if (isCloudflaredRunning()) {
      const existing = loadState();
      if (existing?.tunnelUrl && existing?.shortId) {
        // Reuse only if the URL still answers (avoid stale socket after network change)
        const alive = await probeUrlAlive(existing.tunnelUrl);
        throwIfStopped();
        if (alive) {
          console.log(`[Tunnel] already running, reuse: ${existing.tunnelUrl}`);
          const tunnel = { success: true, tunnelUrl: existing.tunnelUrl, shortId: existing.shortId, publicUrl: existing.tunnelUrl, alreadyRunning: true };
          return { tunnel, throwIfStopped };
        }
        console.log("[Tunnel] stale, respawn");
      }
    }

    killCloudflared(localPort);
    ourGeneration = ++svc.tunnelGeneration;
    console.log("[Tunnel] killed existing cloudflared");

    const existing = loadState();
    const shortId = existing?.shortId || generateShortId();

    const onUrlUpdate = async (url) => {
      if (token.cancelled) return;
      console.log(`[Tunnel] url updated: ${url}`);
      saveState({ shortId, tunnelUrl: url });
      await updateSettings({ tunnelEnabled: true, tunnelUrl: url });
    };

    // Register exit handler BEFORE spawn so it fires even on early exit
    setUnexpectedExitHandler(() => {
      console.warn("[Tunnel] cloudflared exited unexpectedly, scheduling respawn");
      svc.tunnelGeneration++;
      svc.spawnInProgress = false;
      if (onUnexpectedExit) onUnexpectedExit();
    });

    const binaryPath = await ensureCloudflared();
    throwIfStopped();
    const { tunnelUrl } = await spawnQuickTunnel(binaryPath, localPort, onUrlUpdate);
    console.log(`[Tunnel] spawned: ${tunnelUrl}`);
    throwIfStopped();

    saveState({ shortId, tunnelUrl });
    await updateSettings({ tunnelEnabled: true, tunnelUrl });

    // The quick-tunnel URL is the public URL. (Upstream also registered it with a
    // 9router-run relay for a stable address; regent doesn't send traffic there.)
    await waitForHealth(tunnelUrl, throwIfStopped);
    console.log("[Tunnel] URL healthy");

    console.log("[Tunnel] enable success");
    return { tunnel: { success: true, tunnelUrl, shortId, publicUrl: tunnelUrl }, throwIfStopped };
  } catch (e) {
    // Suppress noise when spawn was deliberately killed (restart/disable superseded it)
    if (!/cloudflared killed|tunnel cancelled/.test(e.message)) {
      console.error(`[Tunnel] enable error: ${e.message}`);
    }
    throw e;
  } finally {
    if (svc.cancelToken === token) svc.spawnInProgress = false;
  }
}

export async function disableTunnel() {
  console.log("[Tunnel] disable");
  if (!killCloudflared(svc.activeLocalPort)) {
    throw new Error("Regent couldn't check the tunnel's process, so the tunnel may still be running. Try again.");
  }
  // Abort any in-flight enable so it cannot resurrect state after we clear it
  svc.cancelToken.cancelled = true;
  svc.tunnelGeneration++;
  setUnexpectedExitHandler(null);

  const state = loadState();
  if (state) saveState({ shortId: state.shortId, tunnelUrl: null });

  await updateSettings({ tunnelEnabled: false, tunnelUrl: "" });
  // Force-clear flags so a subsequent enable is not blocked by a stuck spawnInProgress
  svc.spawnInProgress = false;
  svc.activeLocalPort = null;
  return { success: true };
}

export async function getTunnelStatus() {
  const settings = await getSettings();
  const settingsEnabled = settings.tunnelEnabled === true;
  const state = loadState();
  const shortId = state?.shortId || "";
  const tunnelUrl = state?.tunnelUrl || "";
  const publicUrl = tunnelUrl;

  // Lazy: skip PID probe entirely when user disabled tunnel
  const running = settingsEnabled ? isCloudflaredRunning() : false;

  return {
    enabled: settingsEnabled && running,
    settingsEnabled,
    tunnelUrl,
    shortId,
    publicUrl,
    running
  };
}
