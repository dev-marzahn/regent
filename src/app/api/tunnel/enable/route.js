import { NextResponse } from "next/server";
import { enableTunnel } from "@/lib/tunnel";
import { getSettings } from "@/lib/localDb";
import { tunnelExposureProblem } from "@/lib/tunnel/exposureGuard";
import { configureTunnelMonitoring } from "@/shared/services/initializeApp";

const DNS_WARMUP_DELAY_MS = 8000;

function watchEnabledTunnels() {
  getSettings()
    .then(configureTunnelMonitoring)
    .catch((error) => console.warn("Tunnel monitor start failed:", error.message));
}

export async function POST() {
  try {
    const problem = await tunnelExposureProblem();
    if (problem) return NextResponse.json({ error: problem, code: "unsafe" }, { status: 403 });
    const { tunnel, throwIfStopped } = await enableTunnel().finally(watchEnabledTunnels);
    // Wait for DNS warmup to propagate at Cloudflare edge after tunnel registered
    await new Promise((r) => setTimeout(r, DNS_WARMUP_DELAY_MS));
    throwIfStopped();
    return NextResponse.json(tunnel);
  } catch (error) {
    console.error("Tunnel enable error:", error);
    return NextResponse.json({ error: error.message }, { status: 500 });
  }
}
