import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { usageKeyRef } from "@/lib/db/helpers/usageKeyRef.js";

let tempDir;
const originalDataDir = process.env.DATA_DIR;
let db;
let adapter;
let budgetsRepo;
let budgets;
let keyAccess;
let enforceBudget;

const TOKEN_CAP = { type: "tokens", value: 1000, reset: "never" };
const PAST = "2020-01-01T00:00:00.000Z";
const FUTURE = "2099-01-01T00:00:00.000Z";

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-key-limits-gate-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  delete global._regentBudgetState;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  adapter = await (await import("@/lib/db/driver.js")).getAdapter();
  budgetsRepo = await import("@/lib/db/repos/budgetsRepo.js");
  budgets = await import("@/lib/budgets/index.js");
  keyAccess = await import("@/sse/services/keyAccess.js");
  ({ enforceBudget } = await import("@/sse/services/budget.js"));
});

afterAll(() => {
  try {
    global._dbAdapter?.instance?.close?.();
  } catch {}
  delete global._dbAdapter;
  delete global._regentBudgetState;
  fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

beforeEach(() => {
  adapter.run("DELETE FROM usageHistory");
  adapter.run("DELETE FROM budgets");
  adapter.run("DELETE FROM budgetAlerts");
  adapter.run("DELETE FROM apiKeys");
  budgets.invalidateBudgetCache({ counters: true });
});

const requestFor = (key) =>
  new Request("http://localhost/v1/chat/completions", {
    headers: { Authorization: `Bearer ${key.key}` },
  });

function spend(key, { cost = 0, tokens = 0 }) {
  adapter.run(
    "INSERT INTO usageHistory(timestamp, provider, model, apiKey, promptTokens, completionTokens, cost, status) VALUES(?, 'openai', 'gpt-5', ?, ?, 0, ?, 'ok')",
    [new Date().toISOString(), usageKeyRef(adapter, key.key), tokens, cost],
  );
}

async function capSpend(key, spendLimit) {
  await budgetsRepo.setBudget(budgetsRepo.keyScope(key.id), {
    enabled: true,
    period: "month",
    spendLimit,
    tokenLimit: null,
    requestLimit: null,
    warnAt: [],
    hardStop: true,
    contactEmail: "",
  });
  budgets.invalidateBudgetCache({ counters: true });
}

async function keyGate(key, model = "openai/gpt-5") {
  const context = await keyAccess.getKeyAccessContext(requestFor(key));
  return keyAccess.enforceKeyAccess(context, model);
}

async function errorOf(response) {
  return (await response.json()).error;
}

describe("key editor", () => {
  async function edit(id, data) {
    const { PUT } = await import("@/app/api/keys/[id]/route.js");
    const request = new Request(`http://localhost/api/keys/${id}`, {
      method: "PUT",
      body: JSON.stringify(data),
    });
    return PUT(request, { params: Promise.resolve({ id }) });
  }

  it("retains usage through edits and rotation and clears optional fields explicitly", async () => {
    const key = await db.createApiKey("demo", "machine-1");
    spend(key, { tokens: 1001 });
    const limit = { ...TOKEN_CAP, reset: "weekly" };
    expect(
      (await edit(key.id, { name: " edited ", note: " note ", limit, expiresAt: FUTURE })).status,
    ).toBe(200);
    const { rotateApiKey } = await import("@/lib/db/repos/apiKeysRepo.js");
    const rotated = await rotateApiKey(key.id, key.key, "machine-1");
    expect(rotated).toMatchObject({ name: "edited", note: "note", limit, expiresAt: FUTURE });
    expect((await keyGate(rotated)).status).toBe(429);
    const { GET } = await import("@/app/api/keys/route.js");
    expect((await (await GET()).json()).keys[0].limitStatus).toMatchObject({
      used: 1001,
      blocked: true,
    });
    expect((await edit(key.id, { note: null, limit: null, expiresAt: null })).status).toBe(200);
    expect(await keyGate(rotated)).toBeNull();
  });

  it.each([
    { name: " " },
    { note: 42 },
    { expiresAt: "invalid" },
    { limit: { ...TOKEN_CAP, value: 0.5 } },
    { limit: { ...TOKEN_CAP, value: true } },
    { limit: { ...TOKEN_CAP, reset: "hourly" } },
  ])("rejects malformed edits atomically: %j", async (data) => {
    const key = await db.createApiKey("demo", "machine-1");
    expect((await edit(key.id, { isActive: false, ...data })).status).toBe(400);
    expect(await db.validateApiKey(key.key)).toBe(true);
  });
});

describe("expired keys", () => {
  it("logs only a masked key for an unnamed expired key", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    try {
      const record = { id: "internal-id", key: "demo-private-1234", expiresAt: PAST };
      expect((await keyAccess.checkKeyLimits(record)).status).toBe(401);
      const logs = warn.mock.calls.flat().join(" ");
      expect(logs).toContain("demo...1234");
      for (const secret of [record.id, record.key, PAST]) expect(logs).not.toContain(secret);
    } finally {
      warn.mockRestore();
    }
  });

  it("answers 401 key_expired, without retry, and fails validation", async () => {
    const key = await db.createApiKey("expired", "machine-1", { expiresAt: PAST });

    const refusal = await keyGate(key);

    expect(refusal.status).toBe(401);
    expect(refusal.headers.get("x-should-retry")).toBe("false");
    expect(await errorOf(refusal)).toMatchObject({ code: "key_expired" });
    expect(await db.validateApiKey(key.key)).toBe(false);
  });

  it("lets a key with a future expiry through", async () => {
    const key = await db.createApiKey("fresh", "machine-1", { expiresAt: FUTURE });

    expect(await keyGate(key)).toBeNull();
    expect(await db.validateApiKey(key.key)).toBe(true);
  });

  it("rejects a key once an edit moves its expiry into the past", async () => {
    const key = await db.createApiKey("soon", "machine-1", { expiresAt: FUTURE });
    await db.updateApiKey(key.id, { expiresAt: PAST });

    expect((await keyGate(key)).status).toBe(401);
  });

  it("rejects an expired key even when it has no other limits and an unrestricted allow list", async () => {
    const key = await db.createApiKey("expired-open", "machine-1", { expiresAt: PAST });
    expect((await db.getApiKeyById(key.id)).access.restricted).toBe(false);

    expect((await keyGate(key, "Main")).status).toBe(401);
  });
});

describe("period usage across keys", () => {
  const WEDNESDAY = new Date("2026-12-16T12:00:00.000Z");
  const limitOf = (reset) => ({ type: "spend", value: 100, reset });

  function record(key, at, { cost = 0, charge = cost, tokens = 0 }) {
    adapter.run(
      "INSERT INTO usageHistory(timestamp, provider, model, apiKey, promptTokens, completionTokens, cost, charge, status) VALUES(?, 'openai', 'gpt-5', ?, ?, 0, ?, ?, 'ok')",
      [at, usageKeyRef(adapter, key.key), tokens, cost, charge],
    );
  }

  async function usageOf(keys) {
    const { getApiKeysPeriodUsage } = await import("@/lib/db/repos/apiKeysRepo.js");
    return getApiKeysPeriodUsage(keys, WEDNESDAY);
  }

  it("starts the weekly window on Monday 00:00 UTC", async () => {
    const key = await db.createApiKey("weekly", "machine-1", { limit: limitOf("weekly") });
    record(key, "2026-12-13T23:59:59.999Z", { cost: 7, tokens: 70 });
    record(key, "2026-12-14T00:00:00.000Z", { cost: 2, tokens: 20 });
    record(key, "2026-12-16T08:00:00.000Z", { cost: 3, tokens: 30 });

    expect((await usageOf([key])).get(key.id)).toEqual({ spend: 5, tokens: 50 });
  });

  it("starts the monthly window on the 1st 00:00 UTC", async () => {
    const key = await db.createApiKey("monthly", "machine-1", { limit: limitOf("monthly") });
    record(key, "2026-11-30T23:59:59.999Z", { cost: 9, tokens: 90 });
    record(key, "2026-12-01T00:00:00.000Z", { cost: 4, tokens: 40 });

    expect((await usageOf([key])).get(key.id)).toEqual({ spend: 4, tokens: 40 });
  });

  it("starts the daily window at 00:00 UTC and counts everything for a lifetime limit", async () => {
    const daily = await db.createApiKey("daily", "machine-1", { limit: limitOf("daily") });
    const lifetime = await db.createApiKey("lifetime", "machine-1", { limit: limitOf("never") });
    for (const key of [daily, lifetime]) {
      record(key, "2026-12-15T23:59:59.999Z", { cost: 1, tokens: 10 });
      record(key, "2026-12-16T00:00:00.000Z", { cost: 2, tokens: 20 });
    }

    const usage = await usageOf([daily, lifetime]);

    expect(usage.get(daily.id)).toEqual({ spend: 2, tokens: 20 });
    expect(usage.get(lifetime.id)).toEqual({ spend: 3, tokens: 30 });
  });

  it("counts the billed charge, falling back to cost, not the upstream cost", async () => {
    const key = await db.createApiKey("billed", "machine-1", { limit: limitOf("monthly") });
    record(key, "2026-12-02T00:00:00.000Z", { cost: 1, charge: 3 });
    record(key, "2026-12-03T00:00:00.000Z", { cost: 2, charge: 0.5 });
    adapter.run(
      "INSERT INTO usageHistory(timestamp, provider, model, apiKey, cost, charge, status) VALUES(?, 'openai', 'gpt-5', ?, 4, NULL, 'ok')",
      ["2026-12-04T00:00:00.000Z", usageKeyRef(adapter, key.key)],
    );

    expect((await usageOf([key])).get(key.id).spend).toBe(7.5);
  });

  it("keeps keys with different windows and keys without usage apart", async () => {
    const weekly = await db.createApiKey("weekly", "machine-1", { limit: limitOf("weekly") });
    const monthly = await db.createApiKey("monthly", "machine-1", { limit: limitOf("monthly") });
    const idle = await db.createApiKey("idle", "machine-1", { limit: limitOf("daily") });
    const unlimited = await db.createApiKey("unlimited", "machine-1");
    record(weekly, "2026-12-02T00:00:00.000Z", { cost: 5 });
    record(monthly, "2026-12-02T00:00:00.000Z", { cost: 6 });
    record(unlimited, "2026-12-16T00:00:00.000Z", { cost: 8 });

    const usage = await usageOf([weekly, monthly, idle, unlimited]);

    expect(usage.get(weekly.id)).toEqual({ spend: 0, tokens: 0 });
    expect(usage.get(monthly.id)).toEqual({ spend: 6, tokens: 0 });
    expect(usage.get(idle.id)).toEqual({ spend: 0, tokens: 0 });
    expect(usage.has(unlimited.id)).toBe(false);
  });

  it("reads usage once per distinct window when listing keys", async () => {
    const keys = [];
    for (let i = 0; i < 6; i++) {
      keys.push(await db.createApiKey(`k${i}`, "machine-1", { limit: limitOf(i % 2 ? "weekly" : "monthly") }));
    }
    for (const key of keys) record(key, new Date().toISOString(), { cost: 1 });
    const reads = vi.fn();
    const originalAll = adapter.all.bind(adapter);
    const originalGet = adapter.get.bind(adapter);
    const spied = (original) => (sql, ...rest) => {
      if (String(sql).includes("usageHistory")) reads(sql);
      return original(sql, ...rest);
    };
    adapter.all = spied(originalAll);
    adapter.get = spied(originalGet);

    try {
      const { GET } = await import("@/app/api/keys/route.js");
      const listed = (await (await GET()).json()).keys;

      expect(listed.map((k) => k.limitStatus.used)).toEqual([1, 1, 1, 1, 1, 1]);
      expect(reads).toHaveBeenCalledTimes(2);
    } finally {
      adapter.all = originalAll;
      adapter.get = originalGet;
    }
  });
});

describe("key validation lookup", () => {
  it("reports why each key is refused or accepted from one lookup", async () => {
    const live = await db.createApiKey("live", "machine-1");
    const expired = await db.createApiKey("expired", "machine-1", { expiresAt: PAST });
    const paused = await db.createApiKey("paused", "machine-1");
    await db.updateApiKey(paused.id, { isActive: false });
    const pausedAndExpired = await db.createApiKey("both", "machine-1", { expiresAt: PAST });
    await db.updateApiKey(pausedAndExpired.id, { isActive: false });

    expect(await db.checkApiKey(live.key)).toMatchObject({ valid: true, record: { id: live.id } });
    expect(await db.checkApiKey(expired.key)).toMatchObject({ valid: false, reason: "expired" });
    expect(await db.checkApiKey(paused.key)).toMatchObject({ valid: false, reason: "inactive" });
    expect(await db.checkApiKey(pausedAndExpired.key)).toMatchObject({ valid: false, reason: "inactive" });
    expect(await db.checkApiKey("sk-never-issued")).toEqual({ valid: false, reason: "unknown" });
  });

  it("makes the gateway and the guard refuse an expired key with the same body", async () => {
    const { KEY_EXPIRED_REFUSAL } = await import("@/shared/utils/keyLimits.js");
    const key = await db.createApiKey("expired", "machine-1", { expiresAt: PAST });

    const refusal = await keyGate(key);

    expect(refusal.status).toBe(KEY_EXPIRED_REFUSAL.status);
    expect(await refusal.json()).toEqual(KEY_EXPIRED_REFUSAL.body);
  });
});

describe("customer-facing refusals", () => {
  it("never name the key in an expiry refusal", async () => {
    const key = await db.createApiKey("acme-internal-label", "machine-1", { expiresAt: PAST });

    const { message } = await errorOf(await keyGate(key));

    expect(message).not.toContain("acme-internal-label");
    expect(message).not.toContain(key.id);
  });

  it("never expose the key id of an unnamed key in a quota refusal", async () => {
    const key = await db.createApiKey("", "machine-1", { limit: TOKEN_CAP });
    spend(key, { tokens: 1200 });

    const { message } = await errorOf(await keyGate(key));

    expect(message).not.toContain(key.id);
    expect(message).toContain("1K tokens");
  });

  it("never name a named key in a quota refusal", async () => {
    const key = await db.createApiKey("acme-internal-label", "machine-1", { limit: TOKEN_CAP });
    spend(key, { tokens: 1200 });

    expect((await errorOf(await keyGate(key))).message).not.toContain("acme-internal-label");
  });
});

describe("model catalog routes", () => {
  const ROUTES = [
    ["the model list", () => import("@/app/api/v1/models/route.js"), {}],
    ["a capability list", () => import("@/app/api/v1/models/[...model]/route.js"), { model: ["image"] }],
    ["a model detail", () => import("@/app/api/v1/models/[...model]/route.js"), { model: ["openai", "gpt-5"] }],
  ];

  const catalogResponse = async (loadRoute, params, key) => {
    const { GET } = await loadRoute();
    const request = new Request("http://localhost/v1/models", {
      headers: { Authorization: `Bearer ${key.key}` },
    });
    return GET(request, { params: Promise.resolve(params) });
  };

  it.each(ROUTES)("%s refuses an exhausted unrestricted key with the quota error", async (_, loadRoute, params) => {
    const key = await db.createApiKey("capped", "machine-1", { limit: TOKEN_CAP });
    spend(key, { tokens: 1200 });

    const response = await catalogResponse(loadRoute, params, key);

    expect(response.status).toBe(429);
    expect(response.headers.get("x-should-retry")).toBe("false");
    expect(await errorOf(response)).toMatchObject({ code: "quota_exceeded" });
  });

  it.each(ROUTES)("%s refuses an exhausted restricted key with the quota error", async (_, loadRoute, params) => {
    const key = await db.createApiKey("capped-restricted", "machine-1", { limit: TOKEN_CAP });
    await db.updateApiKey(key.id, { access: { restricted: true, allow: ["openai/gpt-5"] } });
    spend(key, { tokens: 1200 });

    expect((await catalogResponse(loadRoute, params, key)).status).toBe(429);
  });

  it.each(ROUTES)("%s refuses an expired key with key_expired", async (_, loadRoute, params) => {
    const key = await db.createApiKey("expired", "machine-1", { expiresAt: PAST });

    const response = await catalogResponse(loadRoute, params, key);

    expect(response.status).toBe(401);
    expect(await errorOf(response)).toMatchObject({ code: "key_expired" });
  });

  it("still lists models for an unrestricted key with room under its cap", async () => {
    const key = await db.createApiKey("room", "machine-1", { limit: TOKEN_CAP });
    spend(key, { tokens: 400 });

    const response = await catalogResponse(ROUTES[0][1], {}, key);

    expect(response.status).toBe(200);
    expect((await response.json()).data.length).toBeGreaterThan(0);
  });
});

describe("token caps", () => {
  it("answers 429 quota_exceeded, without retry, once the cap is used up", async () => {
    const key = await db.createApiKey("capped", "machine-1", { limit: TOKEN_CAP });
    spend(key, { tokens: 1200 });

    const refusal = await keyGate(key);

    expect(refusal.status).toBe(429);
    expect(refusal.headers.get("x-should-retry")).toBe("false");
    expect(await errorOf(refusal)).toMatchObject({ code: "quota_exceeded" });
  });

  it("lets requests through while usage is under the cap", async () => {
    const key = await db.createApiKey("under", "machine-1", { limit: TOKEN_CAP });
    spend(key, { tokens: 400 });

    expect(await keyGate(key)).toBeNull();
  });

  it("refuses exactly when usage reaches the cap", async () => {
    const key = await db.createApiKey("exact", "machine-1", { limit: TOKEN_CAP });
    spend(key, { tokens: 1000 });

    expect((await keyGate(key)).status).toBe(429);
  });

  it("counts only the capped key's own usage", async () => {
    const capped = await db.createApiKey("capped", "machine-1", { limit: TOKEN_CAP });
    const other = await db.createApiKey("other", "machine-1");
    spend(other, { tokens: 50_000 });

    expect(await keyGate(capped)).toBeNull();
  });

  it("stops refusing after the limit is raised or removed", async () => {
    const key = await db.createApiKey("raised", "machine-1", { limit: TOKEN_CAP });
    spend(key, { tokens: 1200 });
    expect((await keyGate(key)).status).toBe(429);

    await db.updateApiKey(key.id, { limit: { ...TOKEN_CAP, value: 5000 } });
    expect(await keyGate(key)).toBeNull();

    await db.updateApiKey(key.id, { limit: null });
    spend(key, { tokens: 1_000_000 });
    expect(await keyGate(key)).toBeNull();
  });

  it("applies to restricted keys too, before the allow list is consulted", async () => {
    const key = await db.createApiKey("restricted", "machine-1", { limit: TOKEN_CAP });
    await db.updateApiKey(key.id, { access: { restricted: true, allow: ["Main"] } });
    spend(key, { tokens: 1200 });

    const refusal = await keyGate(key, "openai/not-allowed");

    expect(refusal.status).toBe(429);
    expect(await errorOf(refusal)).toMatchObject({ code: "quota_exceeded" });
  });
});

describe("unlimited keys", () => {
  it("are never refused, whatever they have used", async () => {
    const key = await db.createApiKey("unlimited", "machine-1");
    spend(key, { cost: 9999, tokens: 999_999_999 });

    expect(await keyGate(key)).toBeNull();
    expect(await enforceBudget(requestFor(key))).toBeNull();
    expect(await db.validateApiKey(key.key)).toBe(true);
  });

  it("see no gate for an unknown key or a request without a key", async () => {
    expect(await keyAccess.getKeyAccessContext(requestFor({ key: "sk-unknown" }))).toBeNull();
    expect(
      await keyAccess.getKeyAccessContext(new Request("http://localhost/v1/chat/completions")),
    ).toBeNull();
  });
});

describe("spend caps alongside key limits", () => {
  it("still refuses with budget_exceeded when the key's token cap has room", async () => {
    const key = await db.createApiKey("both", "machine-1", { limit: TOKEN_CAP });
    await capSpend(key, 1);
    spend(key, { cost: 2, tokens: 100 });

    expect(await keyGate(key)).toBeNull();
    const refusal = await enforceBudget(requestFor(key));
    expect(refusal.status).toBe(429);
    expect(await errorOf(refusal)).toMatchObject({ code: "budget_exceeded" });
  });

  it("refuses with quota_exceeded when only the token cap is used up", async () => {
    const key = await db.createApiKey("tokens-only", "machine-1", { limit: TOKEN_CAP });
    await capSpend(key, 100);
    spend(key, { cost: 0.01, tokens: 1500 });

    expect(await enforceBudget(requestFor(key))).toBeNull();
    expect((await keyGate(key)).status).toBe(429);
  });

  it("refuses on both gates when both are used up, each with its own code", async () => {
    const key = await db.createApiKey("exhausted", "machine-1", { limit: TOKEN_CAP });
    await capSpend(key, 1);
    spend(key, { cost: 2, tokens: 1500 });

    expect(await errorOf(await keyGate(key))).toMatchObject({ code: "quota_exceeded" });
    expect(await errorOf(await enforceBudget(requestFor(key)))).toMatchObject({
      code: "budget_exceeded",
    });
  });

  it("enforces a spend cap on a key that has no limit or expiry of its own", async () => {
    const key = await db.createApiKey("spend-only", "machine-1");
    await capSpend(key, 1);
    spend(key, { cost: 2 });

    expect(await keyGate(key)).toBeNull();
    expect((await enforceBudget(requestFor(key))).status).toBe(429);
  });

  it("expiry wins over a spend cap with room", async () => {
    const key = await db.createApiKey("expired-with-room", "machine-1", { expiresAt: PAST });
    await capSpend(key, 1000);

    expect((await keyGate(key)).status).toBe(401);
    expect(await enforceBudget(requestFor(key))).toBeNull();
  });
});
