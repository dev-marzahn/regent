import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { usageKeyRef } from "@/lib/db/helpers/usageKeyRef.js";

const PREVIOUS_SCHEMA_VERSION = "4";
const PREVIOUS_API_KEY_COLUMNS = [
  "id",
  "key",
  "name",
  "machineId",
  "isActive",
  "createdAt",
  "accessRestricted",
  "accessAllow",
];
const LAST_PREVIOUS_MIGRATION = "6";

let tempDir;
const originalDataDir = process.env.DATA_DIR;

async function boot() {
  delete global._dbAdapter;
  delete global._regentBudgetState;
  vi.resetModules();
  const db = await import("@/lib/db/index.js");
  const { getAdapter } = await import("@/lib/db/driver.js");
  return { db, adapter: await getAdapter() };
}

function closeAdapter() {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
}

function downgradeToPreviousSchema() {
  closeAdapter();
  const file = path.join(tempDir, "db", "data.sqlite");
  const raw = new DatabaseSync(file);
  const extraColumns = raw
    .prepare("PRAGMA table_info(apiKeys)")
    .all()
    .map((column) => column.name)
    .filter((name) => !PREVIOUS_API_KEY_COLUMNS.includes(name));
  for (const name of extraColumns) raw.exec(`ALTER TABLE apiKeys DROP COLUMN ${name}`);
  raw
    .prepare("UPDATE _meta SET value = ? WHERE key = 'backupSchemaVersion'")
    .run(PREVIOUS_SCHEMA_VERSION);
  raw
    .prepare("UPDATE _meta SET value = ? WHERE key = 'schemaVersion'")
    .run(LAST_PREVIOUS_MIGRATION);
  raw.close();
}

function insertUsage(adapter, key, { cost, tokens, at }) {
  adapter.run(
    "INSERT INTO usageHistory(timestamp, provider, model, apiKey, promptTokens, completionTokens, cost, status) VALUES(?, 'openai', 'gpt-5', ?, ?, 0, ?, 'ok')",
    [at, usageKeyRef(adapter, key), tokens, cost],
  );
}

async function seedPopulatedInstall() {
  const { db, adapter } = await boot();
  const restricted = await db.createApiKey("restricted", "machine-1");
  await db.updateApiKey(restricted.id, { access: { restricted: true, allow: ["Main"] } });
  const paused = await db.createApiKey("paused", "machine-1");
  await db.updateApiKey(paused.id, { isActive: false });
  const open = await db.createApiKey("open", "machine-1");

  const { setBudget, keyScope, GLOBAL_SCOPE } = await import("@/lib/db/repos/budgetsRepo.js");
  await setBudget(keyScope(open.id), {
    enabled: true,
    period: "month",
    spendLimit: 25,
    tokenLimit: null,
    requestLimit: null,
    warnAt: [80],
    hardStop: true,
    contactEmail: "",
  });
  await setBudget(GLOBAL_SCOPE, {
    enabled: true,
    period: "day",
    spendLimit: 100,
    tokenLimit: null,
    requestLimit: null,
    warnAt: [],
    hardStop: false,
    contactEmail: "",
  });

  await db.createProviderConnection({
    provider: "openai",
    authType: "apikey",
    name: "primary",
    apiKey: "sk-upstream-primary",
    isActive: true,
  });
  await db.createProviderConnection({
    provider: "openai",
    authType: "apikey",
    name: "backup",
    apiKey: "sk-upstream-backup",
    isActive: true,
  });
  await db.createCombo({ name: "Main", models: ["openai/gpt-5", "openai/gpt-5-mini"] });

  const now = new Date().toISOString();
  insertUsage(adapter, open.key, { cost: 1.25, tokens: 700, at: now });
  insertUsage(adapter, open.key, { cost: 0.75, tokens: 300, at: now });
  insertUsage(adapter, restricted.key, { cost: 0.5, tokens: 100, at: now });

  return { open, restricted, paused };
}

function preservedState(exported) {
  return {
    keys: exported.apiKeys.map(({ id, key, name, machineId, isActive, access }) => ({
      id,
      key,
      name,
      machineId,
      isActive,
      access,
    })),
    budgets: exported.budgets,
    connections: exported.providerConnections.map(
      ({ id, provider, name, apiKey, priority, isActive }) => ({
        id,
        provider,
        name,
        apiKey,
        priority,
        isActive,
      }),
    ),
    combos: exported.combos.map(({ id, name, models }) => ({ id, name, models })),
  };
}

function usageTotals(adapter) {
  return adapter.get(
    "SELECT COUNT(*) AS rows, SUM(cost) AS cost, SUM(promptTokens + completionTokens) AS tokens FROM usageHistory",
  );
}

beforeEach(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-key-limits-"));
  process.env.DATA_DIR = tempDir;
});

afterEach(() => {
  try {
    closeAdapter();
  } catch {}
  delete global._regentBudgetState;
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("upgrading a populated install to per-key limits and expiry", () => {
  it("keeps every key, spend cap, account, provider, combo and usage row", async () => {
    await seedPopulatedInstall();
    const before = await (async () => {
      const { db, adapter } = await boot();
      return { state: preservedState(await db.exportDb()), usage: usageTotals(adapter) };
    })();
    downgradeToPreviousSchema();

    const { db, adapter } = await boot();

    expect(preservedState(await db.exportDb())).toEqual(before.state);
    expect(usageTotals(adapter)).toEqual(before.usage);
    expect(before.state.keys).toHaveLength(3);
    expect(before.state.budgets).toHaveLength(2);
    expect(before.state.connections).toHaveLength(2);
    expect(before.usage.rows).toBe(3);
  });

  it("reads every existing key as unlimited and non-expiring, and still validates it", async () => {
    const { open, restricted, paused } = await seedPopulatedInstall();
    downgradeToPreviousSchema();

    const { db } = await boot();

    for (const { id } of [open, restricted, paused]) {
      const key = await db.getApiKeyById(id);
      expect(key.limit ?? null).toBeNull();
      expect(key.expiresAt ?? null).toBeNull();
    }
    expect(await db.validateApiKey(open.key)).toBe(true);
    expect(await db.validateApiKey(restricted.key)).toBe(true);
    expect(await db.validateApiKey(paused.key)).toBe(false);
    expect((await db.getApiKeyById(restricted.id)).access).toEqual({
      restricted: true,
      allow: ["Main"],
    });
  });

  it("still enforces the existing spend cap after the upgrade", async () => {
    const { open } = await seedPopulatedInstall();
    const { keyScope, setBudget } = await import("@/lib/db/repos/budgetsRepo.js");
    await setBudget(keyScope(open.id), {
      enabled: true,
      period: "month",
      spendLimit: 1,
      tokenLimit: null,
      requestLimit: null,
      warnAt: [],
      hardStop: true,
      contactEmail: "",
    });
    downgradeToPreviousSchema();

    await boot();
    const { enforceBudget } = await import("@/sse/services/budget.js");
    const refusal = await enforceBudget(
      new Request("http://localhost/v1/chat/completions", {
        headers: { Authorization: `Bearer ${open.key}` },
      }),
    );

    expect(refusal.status).toBe(429);
    expect((await refusal.json()).error.code).toBe("budget_exceeded");
  });

  it("creates keys with and without limits after the upgrade, and unlimited keys keep working", async () => {
    await seedPopulatedInstall();
    downgradeToPreviousSchema();
    const { db } = await boot();

    const limit = { type: "tokens", value: 5000, reset: "monthly" };
    const expiresAt = "2099-01-01T00:00:00.000Z";
    const limited = await db.createApiKey("limited", "machine-1", { limit, expiresAt });
    const unlimited = await db.createApiKey("unlimited", "machine-1");

    expect((await db.getApiKeyById(limited.id)).limit).toEqual(limit);
    expect((await db.getApiKeyById(limited.id)).expiresAt).toBe(expiresAt);
    expect((await db.getApiKeyById(unlimited.id)).limit ?? null).toBeNull();
    expect(await db.validateApiKey(limited.key)).toBe(true);
    expect(await db.validateApiKey(unlimited.key)).toBe(true);
  });

  it("keeps limits and expiry across export and import, and restores an older backup as unlimited", async () => {
    await seedPopulatedInstall();
    downgradeToPreviousSchema();
    const { db } = await boot();
    const limit = { type: "usd", value: 12.5, reset: "weekly" };
    const expiresAt = "2099-06-01T00:00:00.000Z";
    const limited = await db.createApiKey("limited", "machine-1", { limit, expiresAt });

    const dump = await db.exportDb();
    await db.importDb(dump);
    const restored = await db.getApiKeyById(limited.id);
    expect(restored.limit).toEqual(limit);
    expect(restored.expiresAt).toBe(expiresAt);

    const older = {
      ...dump,
      apiKeys: dump.apiKeys.map(({ limit: _limit, expiresAt: _expiresAt, ...rest }) => rest),
    };
    await db.importDb(older);
    const withoutLimits = await db.getApiKeyById(limited.id);
    expect(withoutLimits.limit ?? null).toBeNull();
    expect(withoutLimits.expiresAt ?? null).toBeNull();
  });

  it("takes the pre-change safety backup when the schema moves forward", async () => {
    await seedPopulatedInstall();
    downgradeToPreviousSchema();

    await boot();
    const { SCHEMA_VERSION } = await import("@/lib/db/schema.js");
    const backups = fs.readdirSync(path.join(tempDir, "db", "backups"));

    expect(
      backups.some((name) =>
        name.startsWith(`schema-${PREVIOUS_SCHEMA_VERSION}-to-${SCHEMA_VERSION}`),
      ),
    ).toBe(true);
  });
});
