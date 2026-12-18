import { v4 as uuidv4 } from "uuid";
import { getAdapter } from "../driver.js";
import { keyAccessFromColumns, keyAccessToColumns } from "@/shared/utils/keyAccess.js";
import { KEY_ACCESS_UNRESTRICTED } from "@/shared/constants/keyAccess.js";
import { isKeyExpired, limitPeriodBounds } from "@/shared/utils/keyLimits.js";
import { keyRefForId } from "../helpers/usageKeyRef.js";

function limitFromColumns(row) {
  if (!row.limitType || !(row.limitValue > 0)) return null;
  return { type: row.limitType, value: row.limitValue, reset: row.limitReset || "never" };
}

function limitToColumns(limit) {
  return limit ? [limit.type, limit.value, limit.reset] : [null, null, null];
}

export function rowToKey(row) {
  if (!row) return null;
  return {
    id: row.id,
    key: row.key,
    name: row.name,
    note: row.note || null,
    machineId: row.machineId,
    isActive: row.isActive === 1 || row.isActive === true,
    createdAt: row.createdAt,
    access: keyAccessFromColumns(row.accessRestricted, row.accessAllow),
    limit: limitFromColumns(row),
    expiresAt: row.expiresAt || null,
  };
}

export async function getApiKeys() {
  const db = await getAdapter();
  const rows = db.all(`SELECT * FROM apiKeys ORDER BY createdAt ASC`);
  return rows.map(rowToKey);
}

export async function getApiKeyById(id) {
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
  return rowToKey(row);
}

// Used by the /v1 handlers to read the presented key's access settings.
export async function getApiKeyByKey(key) {
  if (!key) return null;
  const db = await getAdapter();
  const row = db.get(`SELECT * FROM apiKeys WHERE key = ?`, [key]);
  return rowToKey(row);
}

export async function createApiKey(name, machineId, limits = {}) {
  if (!machineId) throw new Error("machineId is required");
  const db = await getAdapter();
  const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
  const result = generateApiKeyWithMachine(machineId);
  const apiKey = {
    id: uuidv4(),
    name,
    note: null,
    key: result.key,
    machineId,
    isActive: true,
    createdAt: new Date().toISOString(),
    access: { restricted: false, allow: [] },
    limit: limits.limit || null,
    expiresAt: limits.expiresAt || null,
  };
  const cols = keyAccessToColumns(KEY_ACCESS_UNRESTRICTED);
  db.run(
    `INSERT INTO apiKeys(id, key, name, machineId, isActive, createdAt, accessRestricted, accessAllow, note, limitType, limitValue, limitReset, expiresAt) VALUES(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [apiKey.id, apiKey.key, apiKey.name, apiKey.machineId, 1, apiKey.createdAt, cols.accessRestricted, cols.accessAllow, apiKey.note,
      ...limitToColumns(apiKey.limit), apiKey.expiresAt]
  );
  return apiKey;
}

export async function updateApiKey(id, data) {
  const db = await getAdapter();
  let result = null;
  db.transaction(() => {
    const row = db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]);
    if (!row) return;
    const merged = { ...rowToKey(row), ...data };
    const cols = keyAccessToColumns(merged.access);
    db.run(
      `UPDATE apiKeys SET key = ?, name = ?, machineId = ?, isActive = ?, accessRestricted = ?, accessAllow = ?, note = ?, limitType = ?, limitValue = ?, limitReset = ?, expiresAt = ? WHERE id = ?`,
      [merged.key, merged.name, merged.machineId, merged.isActive ? 1 : 0, cols.accessRestricted, cols.accessAllow, merged.note || null,
        ...limitToColumns(merged.limit), merged.expiresAt || null, id]
    );
    result = rowToKey(db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]));
  });
  return result;
}

export async function deleteApiKey(id) {
  const db = await getAdapter();
  const { retireKeyRef } = await import("../helpers/usageKeyRef.js");
  let res;
  db.transaction(() => {
    // Usage "id:" refs must always name an existing key: move this key's to its hash first.
    const row = db.get(`SELECT key FROM apiKeys WHERE id = ?`, [id]);
    if (row) retireKeyRef(db, id, row.key);
    res = db.run(`DELETE FROM apiKeys WHERE id = ?`, [id]);
    db.run(`DELETE FROM budgets WHERE scope = ?`, [`key:${id}`]);
    db.run(`DELETE FROM apiKeyPlans WHERE keyId = ?`, [id]);
  });
  return (res?.changes ?? 0) > 0;
}

export async function checkApiKey(key) {
  const record = await getApiKeyByKey(key);
  if (!record) return { valid: false, reason: "unknown" };
  if (!record.isActive) return { valid: false, reason: "inactive", record };
  if (isKeyExpired(record)) return { valid: false, reason: "expired", record };
  return { valid: true, record };
}

export async function validateApiKey(key) {
  return (await checkApiKey(key)).valid;
}

const USAGE_REFS_PER_QUERY = 500;

function periodUsageByRef(db, refs, start) {
  const usage = new Map();
  for (let i = 0; i < refs.length; i += USAGE_REFS_PER_QUERY) {
    const chunk = refs.slice(i, i + USAGE_REFS_PER_QUERY);
    const rows = db.all(
      `SELECT apiKey, COALESCE(SUM(COALESCE(charge, cost)), 0) AS spend, COALESCE(SUM(promptTokens + completionTokens), 0) AS tokens
       FROM usageHistory WHERE apiKey IN (${chunk.map(() => "?").join(", ")})${start ? " AND timestamp >= ?" : ""}
       GROUP BY apiKey`,
      start ? [...chunk, start.toISOString()] : chunk
    );
    for (const row of rows) usage.set(row.apiKey, { spend: Number(row.spend) || 0, tokens: Number(row.tokens) || 0 });
  }
  return usage;
}

export async function getApiKeysPeriodUsage(keys, now = new Date()) {
  const db = await getAdapter();
  const idsByReset = new Map();
  for (const { id, limit } of keys) {
    if (!limit) continue;
    idsByReset.set(limit.reset, [...(idsByReset.get(limit.reset) || []), id]);
  }
  const result = new Map();
  for (const [reset, ids] of idsByReset) {
    const byRef = periodUsageByRef(db, ids.map(keyRefForId), limitPeriodBounds(reset, now).start);
    for (const id of ids) result.set(id, byRef.get(keyRefForId(id)) || { spend: 0, tokens: 0 });
  }
  return result;
}

export async function getApiKeyPeriodUsage(keyId, reset, now = new Date()) {
  const ref = keyRefForId(keyId);
  const usage = periodUsageByRef(await getAdapter(), [ref], limitPeriodBounds(reset, now).start);
  return usage.get(ref) ?? { spend: 0, tokens: 0 };
}

export async function rotateApiKey(id, currentKey, machineId) {
  if (!id || !currentKey) return null;
  const db = await getAdapter();
  const targetMachineId =
    machineId || (await (await import("@/shared/utils/machineId")).getConsistentMachineId());
  const { generateApiKeyWithMachine } = await import("@/shared/utils/apiKey");
  let result = null;
  db.transaction(() => {
    let nextKey = null;
    for (let i = 0; i < 5; i++) {
      const candidate = generateApiKeyWithMachine(targetMachineId).key;
      if (!db.get(`SELECT 1 AS x FROM apiKeys WHERE key = ?`, [candidate])) {
        nextKey = candidate;
        break;
      }
    }
    if (!nextKey) throw new Error("Failed to generate a unique API key");
    const res = db.run(`UPDATE apiKeys SET key = ? WHERE id = ? AND key = ? AND isActive = 1`, [
      nextKey,
      id,
      currentKey,
    ]);
    if ((res?.changes ?? 0) === 1) {
      result = rowToKey(db.get(`SELECT * FROM apiKeys WHERE id = ?`, [id]));
    }
  });
  return result;
}
