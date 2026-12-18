import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import {
  openIsolatedDb,
  saveAndFlushRequestDetailAssumingSyncSqlite,
} from "./helpers/libSharedDb.js";

let handle;
let sqliteDb;

beforeAll(async () => {
  handle = await openIsolatedDb("regent-db-behavior-");
  sqliteDb = handle.db;
});

afterAll(() => {
  handle?.close();
});

describe("SQLite DB layer behavior", () => {
  it("defaults requireLogin to true on a fresh database", async () => {
    const settings = await sqliteDb.getSettings();
    expect(settings.requireLogin).toBe(true);
  });
  it("reorders provider connections by priority on update and delete", async () => {
    const c1 = await sqliteDb.createProviderConnection({
      provider: "test",
      authType: "apikey",
      name: "a",
      apiKey: "k1",
    });
    await sqliteDb.createProviderConnection({
      provider: "test",
      authType: "apikey",
      name: "b",
      apiKey: "k2",
    });
    const c3 = await sqliteDb.createProviderConnection({
      provider: "test",
      authType: "apikey",
      name: "c",
      apiKey: "k3",
    });

    const list = await sqliteDb.getProviderConnections({ provider: "test" });
    expect(list).toHaveLength(3);
    expect(list.map((c) => c.priority)).toEqual([1, 2, 3]);

    await sqliteDb.updateProviderConnection(c3.id, { priority: 1 });
    const reordered = await sqliteDb.getProviderConnections({ provider: "test" });
    expect(reordered[0].name).toBe("c");

    await sqliteDb.deleteProviderConnection(c1.id);
    const after = await sqliteDb.getProviderConnections({ provider: "test" });
    expect(after).toHaveLength(2);
    expect(after.every((c) => [1, 2].includes(c.priority))).toBe(true);
  });

  it("persists optional OAuth fields via the JSON column", async () => {
    const c = await sqliteDb.createProviderConnection({
      provider: "p2",
      authType: "oauth",
      email: "x@y.com",
      accessToken: "tok",
      refreshToken: "rtok",
      expiresAt: 12345,
      providerSpecificData: { foo: "bar" },
    });
    const back = await sqliteDb.getProviderConnectionById(c.id);
    expect(back).toMatchObject({
      accessToken: "tok",
      refreshToken: "rtok",
      expiresAt: 12345,
      providerSpecificData: { foo: "bar" },
    });
  });

  it("clears stale routing locks when a connection validates active", async () => {
    const c = await sqliteDb.createProviderConnection({
      provider: "health-reset-update",
      authType: "oauth",
      email: "update@example.com",
      accessToken: "old-token",
    });
    await sqliteDb.updateProviderConnection(c.id, {
      testStatus: "unavailable",
      lastError: "Access denied",
      lastErrorAt: "2026-09-05T00:00:00.000Z",
      errorCode: 403,
      backoffLevel: 3,
      rateLimitedUntil: "2099-01-01T00:00:00.000Z",
      modelLock_modelA: "2099-01-01T00:00:00.000Z",
      modelLock_modelB: "2099-01-01T00:00:00.000Z",
    });

    await sqliteDb.updateProviderConnection(c.id, { testStatus: "active" });

    const back = await sqliteDb.getProviderConnectionById(c.id);
    expect(back).toMatchObject({
      testStatus: "active",
      lastError: null,
      lastErrorAt: null,
      errorCode: null,
      backoffLevel: 0,
      rateLimitedUntil: null,
      modelLock_modelA: null,
      modelLock_modelB: null,
    });
  });

  it("clears stale routing locks when re-saving valid OAuth credentials", async () => {
    const existing = await sqliteDb.createProviderConnection({
      provider: "health-reset-resave",
      authType: "oauth",
      email: "resave@example.com",
      accessToken: "old-token",
    });
    await sqliteDb.updateProviderConnection(existing.id, {
      testStatus: "unavailable",
      lastError: "Access denied",
      errorCode: 403,
      backoffLevel: 2,
      modelLock_modelA: "2099-01-01T00:00:00.000Z",
    });

    const resaved = await sqliteDb.createProviderConnection({
      provider: "health-reset-resave",
      authType: "oauth",
      email: "resave@example.com",
      accessToken: "new-token",
      testStatus: "active",
    });

    expect(resaved.id).toBe(existing.id);
    const back = await sqliteDb.getProviderConnectionById(existing.id);
    expect(back).toMatchObject({
      accessToken: "new-token",
      testStatus: "active",
      lastError: null,
      errorCode: null,
      backoffLevel: 0,
      modelLock_modelA: null,
    });
  });

  it("keeps active soft warnings across a health reset", async () => {
    const c = await sqliteDb.createProviderConnection({
      provider: "health-reset-warning",
      authType: "oauth",
      email: "warning@example.com",
    });
    await sqliteDb.updateProviderConnection(c.id, {
      testStatus: "unavailable",
      lastError: "Old failure",
      modelLock_modelA: "2099-01-01T00:00:00.000Z",
    });

    const warningAt = "2026-09-06T00:00:00.000Z";
    await sqliteDb.updateProviderConnection(c.id, {
      testStatus: "active",
      lastError: "Connected, but credits are exhausted",
      lastErrorAt: warningAt,
    });

    const back = await sqliteDb.getProviderConnectionById(c.id);
    expect(back).toMatchObject({
      testStatus: "active",
      lastError: "Connected, but credits are exhausted",
      lastErrorAt: warningAt,
      errorCode: null,
      backoffLevel: 0,
      modelLock_modelA: null,
    });
  });

  it("uses GitHub login as fallback name for GitHub OAuth connections", async () => {
    const c = await sqliteDb.createProviderConnection({
      provider: "github",
      authType: "oauth",
      accessToken: "tok",
      providerSpecificData: { githubLogin: "octocat" },
    });

    expect(c.name).toBe("octocat");
    const back = await sqliteDb.getProviderConnectionById(c.id);
    expect(back.name).toBe("octocat");
  });

  it("sorts proxy pools by updatedAt descending", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    try {
      vi.setSystemTime(new Date("2026-09-01T00:00:00.000Z"));
      const p1 = await sqliteDb.createProxyPool({ name: "p1", proxyUrl: "http://a", type: "http" });
      vi.setSystemTime(new Date("2026-09-01T00:01:00.000Z"));
      const p2 = await sqliteDb.createProxyPool({ name: "p2", proxyUrl: "http://b", type: "http" });
      const list = await sqliteDb.getProxyPools();
      expect(list[0].id).toBe(p2.id);
      await sqliteDb.deleteProxyPool(p1.id);
      await sqliteDb.deleteProxyPool(p2.id);
    } finally {
      vi.useRealTimers();
    }
  });

  it("updates custom model caps, clears transport, keeps name, and returns null when missing", async () => {
    await sqliteDb.addCustomModel({
      providerAlias: "p2",
      id: "m2",
      type: "stt",
      name: "Model 2",
      caps: { vision: true },
      transport: "realtime",
    });
    const updated = await sqliteDb.updateCustomModel({
      providerAlias: "p2",
      id: "m2",
      type: "stt",
      caps: { reasoning: true },
    });
    expect(updated).toEqual({
      providerAlias: "p2",
      id: "m2",
      type: "stt",
      name: "Model 2",
      caps: { reasoning: true },
    });
    const stored = (await sqliteDb.getCustomModels()).find((m) => m.id === "m2");
    expect(stored.caps).toEqual({ reasoning: true });
    expect(stored.transport).toBeUndefined();
    expect(
      await sqliteDb.updateCustomModel({ providerAlias: "p2", id: "nope", type: "stt", caps: {} }),
    ).toBeNull();
    await sqliteDb.deleteCustomModel({ providerAlias: "p2", id: "m2", type: "stt" });
  });

  it("records usage history, aggregates stats, and builds 24h and 7d chart buckets", async () => {
    await sqliteDb.saveRequestUsage({
      provider: "openai",
      model: "gpt-4",
      connectionId: "c1",
      tokens: { prompt_tokens: 100, completion_tokens: 50 },
      endpoint: "/v1/chat/completions",
      status: "ok",
    });
    await sqliteDb.saveRequestUsage({
      provider: "openai",
      model: "gpt-4",
      connectionId: "c1",
      tokens: { prompt_tokens: 200, completion_tokens: 100 },
      endpoint: "/v1/chat/completions",
      status: "ok",
    });

    const hist = await sqliteDb.getUsageHistory({ provider: "openai" });
    expect(hist.length).toBeGreaterThanOrEqual(2);
    expect(hist[0].tokens.prompt_tokens).toBeDefined();

    const stats = await sqliteDb.getUsageStats("24h");
    expect(stats.totalRequests).toBeGreaterThanOrEqual(2);
    expect(stats.byProvider.openai.requests).toBeGreaterThanOrEqual(2);
    expect(stats.byProvider.openai.promptTokens).toBeGreaterThanOrEqual(300);

    const chart24h = await sqliteDb.getChartData("24h");
    expect(chart24h).toHaveLength(24);
    expect(chart24h[0]).toHaveProperty("label");
    expect(chart24h[0]).toHaveProperty("tokens");
    expect(chart24h[0]).toHaveProperty("cost");

    const chart7d = await sqliteDb.getChartData("7d");
    expect(chart7d).toHaveLength(7);
  });

  it("tracks in-memory pending requests", () => {
    sqliteDb.trackPendingRequest("gpt-4", "openai", "c1", true);
    expect(global._pendingRequests.byModel["gpt-4 (openai)"]).toBe(1);
    sqliteDb.trackPendingRequest("gpt-4", "openai", "c1", false);
    expect(global._pendingRequests.byModel["gpt-4 (openai)"]).toBeUndefined();
  });

  it("saves request details and queries them with paging", async () => {
    await sqliteDb.updateSettings({ enableObservability: true });

    await saveAndFlushRequestDetailAssumingSyncSqlite(sqliteDb, {
      id: "d1",
      provider: "openai",
      model: "gpt-4",
      connectionId: "c1",
      status: "ok",
      tokens: { prompt_tokens: 10 },
      request: { method: "POST" },
      response: { status: 200 },
    });

    const got = await sqliteDb.getRequestDetailById("d1");
    expect(got).not.toBeNull();
    expect(got.id).toBe("d1");

    const list = await sqliteDb.getRequestDetails({ provider: "openai" });
    expect(list.details.length).toBeGreaterThanOrEqual(1);
    expect(list.pagination.totalItems).toBeGreaterThanOrEqual(1);
  });

  it("auto-generates an id for provider nodes and returns all MITM aliases when no tool is passed", async () => {
    const node = await sqliteDb.createProviderNode({
      type: "openai",
      name: "AutoId",
      baseUrl: "https://api.test",
      apiType: "openai",
    });
    expect(node.id).toBeTruthy();
    await sqliteDb.deleteProviderNode(node.id);

    await sqliteDb.setMitmAliasAll("cursor", { "gpt-5": "claude-3" });
    expect((await sqliteDb.getMitmAlias()).cursor).toEqual({ "gpt-5": "claude-3" });
  });

  it("round-trips exportDb and importDb", async () => {
    const exported = await sqliteDb.exportDb();
    expect(exported.settings).toBeDefined();
    expect(Array.isArray(exported.providerConnections)).toBe(true);
    expect(typeof exported.modelAliases).toBe("object");

    await sqliteDb.setModelAlias("marker", "before");
    const snap = await sqliteDb.exportDb();

    await sqliteDb.setModelAlias("marker", "after");
    expect((await sqliteDb.getModelAliases()).marker).toBe("after");

    await sqliteDb.importDb(snap);
    expect((await sqliteDb.getModelAliases()).marker).toBe("before");
  });
});
