
import { getProviderConnections, getProviderConnectionById, updateProviderConnection } from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import {
  getActiveModelLockKey,
  getModelLockStatusCode,
  buildClearAttributableModelLocksUpdate,
} from "open-sse/services/accountFallback.js";
import { getClaudeUsage } from "open-sse/services/usage/claude.js";
import { refreshAndUpdateCredentials } from "@/lib/connectionCredentials.js";
import * as log from "../utils/logger.js";

const PROBE_TTL_MS = 300_000;
const probes = new Map();

import { proxyOptionsFromConfig as buildProxyOptions } from "open-sse/utils/proxyScope.js";

function isWindowExhausted(window) {
  if (!window || typeof window !== "object") return false;
  if (typeof window.used === "number") return window.used >= 100;
  if (typeof window.remainingPercentage === "number") return window.remainingPercentage <= 0;
  return false;
}

export function isClaudeUsageAvailable(usage, model = null) {
  if (usage?.plan !== "Claude Code") return false;
  const quotas = usage?.quotas;
  if (!quotas || typeof quotas !== "object") return false;

  const entries = Object.entries(quotas).filter(([, w]) =>
    w && typeof w === "object" && (typeof w.used === "number" || typeof w.remainingPercentage === "number")
  );
  if (entries.length === 0) return false;

  if (isWindowExhausted(quotas["session (5h)"])) return false;
  if (isWindowExhausted(quotas["weekly (7d)"])) return false;

  const lowerModel = model ? String(model).toLowerCase() : null;
  for (const [key, window] of entries) {
    const match = key.match(/^weekly (.+) \(7d\)$/);
    if (!match) continue;
    const family = match[1].trim().toLowerCase();
    if (!lowerModel || lowerModel.includes(family)) {
      if (isWindowExhausted(window)) return false;
    }
  }

  return true;
}

async function probeConnection(conn, model) {
  let connection = conn;
  try {
    const proxyConfig = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
    const proxyOptions = buildProxyOptions(proxyConfig);

    try {
      const refreshed = await refreshAndUpdateCredentials(connection, false, proxyOptions);
      connection = refreshed.connection || connection;
    } catch (refreshError) {
      log.debug("AUTH", `claude | refresh before usage probe failed: ${refreshError.message}`);
    }
    if (!connection.accessToken) return false;

    const usage = await getClaudeUsage(connection.accessToken, proxyOptions, { force: true });
    if (!isClaudeUsageAvailable(usage, model)) return false;

    const latest = await getProviderConnectionById(connection.id);
    const update = buildClearAttributableModelLocksUpdate(latest, { model, statusCode: 429, observed: connection });
    if (!update) return false;
    await updateProviderConnection(connection.id, update);
    log.info("AUTH", `claude | upstream usage reset detected, cleared locks for ${connection.id?.slice(0, 8)}`);
    return true;
  } catch (error) {
    log.debug("AUTH", `claude | usage recovery probe failed: ${error.message}`);
    return false;
  }
}

function hasRateLimitLock(conn, model) {
  const lockKey = getActiveModelLockKey(conn, model);
  return lockKey !== null && getModelLockStatusCode(conn, lockKey) === 429;
}

function probeOnce(conn, model, now) {
  const key = JSON.stringify([conn.id, model]);
  const existing = probes.get(key);
  if (existing) return existing.inFlight ?? false;
  const probe = { startedAt: now };
  probe.inFlight = probeConnection(conn, model).finally(() => {
    probe.inFlight = null;
  });
  probes.set(key, probe);
  return probe.inFlight;
}

export async function recoverClaudeRateLimitLocks(providerId, model) {
  if (providerId !== "claude") return false;

  try {
    const connections = await getProviderConnections({ provider: providerId, isActive: true });
    const now = Date.now();
    for (const [key, { startedAt, inFlight }] of probes) {
      if (!inFlight && now - startedAt >= PROBE_TTL_MS) probes.delete(key);
    }

    const locked = connections.filter((conn) => conn.authType === "oauth" && hasRateLimitLock(conn, model));
    const outcomes = await Promise.all(locked.map((conn) => probeOnce(conn, model, now)));
    return outcomes.some(Boolean);
  } catch (error) {
    log.debug("AUTH", `claude | usage recovery failed: ${error.message}`);
    return false;
  }
}
