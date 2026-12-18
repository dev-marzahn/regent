import { getProviderConnections, updateProviderConnection } from "@/lib/localDb";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import {
  buildClearAttributableModelLocksUpdate,
  getModelLockKey,
  getModelLockStatusCode,
  isModelLockActive,
  MODEL_LOCK_ALL,
} from "open-sse/services/accountFallback.js";
import { getCodexUsage } from "open-sse/services/usage/codex.js";
import { proxyOptionsFromConfig } from "open-sse/utils/proxyScope.js";
import { refreshAndUpdateCredentials } from "@/app/api/usage/[connectionId]/route.js";
import * as log from "../utils/logger.js";

const PROBE_TTL_MS = 60_000;
const probeTimes = new Map();
const inFlightProbes = new Map();

function isRateLimitLockForModel(connection, model) {
  if (!isModelLockActive(connection, model)) return false;
  const key = getModelLockKey(model);
  const activeKey = connection[key] ? key : MODEL_LOCK_ALL;
  return getModelLockStatusCode(connection, activeKey) === 429;
}

function isQuotaClearedForModel(usage, model) {
  if (!usage || typeof usage !== "object") return false;
  const lower = String(model || "").toLowerCase();
  if (lower.includes("spark")) return usage.sparkLimitReached === false;
  if (lower.includes("review")) return usage.reviewLimitReached === false;
  return usage.limitReached === false;
}

async function probeConnection(conn, model) {
  let connection = conn;
  try {
    const proxyConfig = await resolveConnectionProxyConfig(connection.providerSpecificData || {});
    const proxyOptions = proxyOptionsFromConfig(proxyConfig);

    try {
      const refreshed = await refreshAndUpdateCredentials(connection, false, proxyOptions);
      connection = refreshed.connection || connection;
    } catch (refreshError) {
      log.debug("AUTH", `codex | refresh before usage probe failed: ${refreshError.message}`);
    }
    if (!connection.accessToken) return false;

    const usage = await getCodexUsage(connection.accessToken, proxyOptions);
    if (!isQuotaClearedForModel(usage, model)) return false;

    const clearUpdate = buildClearAttributableModelLocksUpdate(connection, {
      model,
      statusCode: 429,
    });
    if (!clearUpdate) return false;

    await updateProviderConnection(connection.id, clearUpdate);
    log.info("AUTH", `codex | upstream usage reset detected, cleared locks for ${connection.id?.slice(0, 8)}`);
    return true;
  } catch (error) {
    log.debug("AUTH", `codex | usage recovery probe failed: ${error.message}`);
    return false;
  }
}

function runSharedProbe(conn, model, now) {
  const probeKey = `${conn.id}:${model || "__all"}`;
  const existing = inFlightProbes.get(probeKey);
  if (existing) return existing;

  if (now - (probeTimes.get(conn.id) || 0) < PROBE_TTL_MS) return Promise.resolve(false);
  probeTimes.set(conn.id, now);

  const pending = probeConnection(conn, model).finally(() => {
    inFlightProbes.delete(probeKey);
  });
  inFlightProbes.set(probeKey, pending);
  return pending;
}

export async function recoverCodexRateLimitLocks(providerId, model) {
  if (providerId !== "codex") return false;

  try {
    const connections = await getProviderConnections({ provider: providerId, isActive: true });
    const now = Date.now();
    for (const [id, probedAt] of probeTimes) {
      if (now - probedAt >= PROBE_TTL_MS) probeTimes.delete(id);
    }

    const locked = connections.filter((conn) => isRateLimitLockForModel(conn, model));
    if (locked.length === 0) return false;

    for (const conn of locked) {
      if (await runSharedProbe(conn, model, now)) return true;
    }
    return false;
  } catch (error) {
    log.debug("AUTH", `codex | usage recovery failed: ${error.message}`);
    return false;
  }
}
