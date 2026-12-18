import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, it, expect, beforeAll, afterAll, vi } from "vite-plus/test";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body, init) => ({ status: init?.status || 200, body, json: async () => body }),
  },
}));

const mimoSessions = vi.hoisted(() => new Map());

vi.mock("@/lib/oauth/utils/server", () => {
  const noop = () => {};
  const unused = () => {
    throw new Error("unexpected helper");
  };
  return {
    startCodexProxy: unused, stopCodexProxy: noop, registerCodexSession: noop,
    getCodexSessionStatus: () => null, clearCodexSession: noop,
    startXaiProxy: unused, stopXaiProxy: noop, registerXaiSession: noop,
    getXaiSessionStatus: () => null, clearXaiSession: noop,
    startTraeProxy: unused, stopTraeProxy: noop, registerTraeSession: noop,
    getTraeSessionStatus: () => null, clearTraeSession: noop,
    startWindsurfProxy: unused, stopWindsurfProxy: noop, registerWindsurfSession: noop,
    getWindsurfSessionStatus: () => null, clearWindsurfSession: noop,
    startZedProxy: unused, stopZedProxy: noop, registerZedSession: noop,
    getZedSessionStatus: () => null, clearZedSession: noop,
    startXiaomiMimoProxy: unused, stopXiaomiMimoProxy: noop, registerXiaomiMimoSession: noop,
    getXiaomiMimoSessionStatus: (state) => mimoSessions.get(state) || null,
    clearXiaomiMimoSession: (state) => mimoSessions.delete(state),
  };
});

vi.mock("open-sse/shared/mimoAccount.js", () => ({
  readDesktopPassToken: vi.fn(async () => null),
}));

vi.mock("@/lib/oauth/utils/ideDetect", () => ({ detectIdeInstalled: vi.fn() }));

vi.mock("@/lib/oauth/providers", () => ({
  getProvider: vi.fn(),
  generateAuthData: vi.fn(),
  extractCodexAccountInfo: vi.fn(() => ({})),
  exchangeTokens: vi.fn(async () => ({
    accessToken: "new-access",
    refreshToken: "new-refresh",
    expiresIn: 3600,
    scope: "user:inference",
  })),
  requestDeviceCode: vi.fn(),
  pollForToken: vi.fn(async () => ({
    success: true,
    tokens: { accessToken: "gh-new-access", refreshToken: "gh-new-refresh", expiresIn: 3600, name: "octocat" },
  })),
}));

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;
let POST;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-reconnect-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  ({ POST } = await import("../../src/app/api/oauth/[provider]/[action]/route.js"));
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

const post = (provider, action, body) =>
  POST(
    new Request(`http://localhost/api/oauth/${provider}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    { params: Promise.resolve({ provider, action }) },
  );

const exchangeBody = { code: "c", redirectUri: "http://localhost/callback", codeVerifier: "v", state: "s" };

async function seedExpired(provider, name, priority) {
  const conn = await db.createProviderConnection({
    provider,
    authType: "oauth",
    name,
    priority,
    accessToken: "old-access",
    refreshToken: "old-refresh",
    expiresAt: "2026-11-30T00:00:00.000Z",
    testStatus: "unavailable",
    lastError: "OAuth access token has expired",
    providerSpecificData: { proxyPoolId: "pool-1" },
  });
  await db.updateProviderConnection(conn.id, { isActive: false });
  return conn;
}

describe("OAuth reconnect keeps the existing connection", () => {
  it("rejects a non-string reconnect target without coercing it to a row id", async () => {
    const old = await seedExpired("claude", "demo", 3);
    const before = await db.getProviderConnectionById(old.id);
    const res = await post("claude", "exchange", { ...exchangeBody, reconnectConnectionId: [old.id] });
    expect(res.status).toBe(400);
    expect(await db.getProviderConnectionById(old.id)).toEqual(before);
  });

  it("/exchange with reconnectConnectionId refreshes tokens in place", async () => {
    const old = await seedExpired("claude", "QUI21 - work", 3);
    const before = (await db.getProviderConnections({ provider: "claude" })).length;

    const res = await post("claude", "exchange", { ...exchangeBody, reconnectConnectionId: old.id });
    expect(res.status).toBe(200);
    expect(res.body.connection.id).toBe(old.id);

    const list = await db.getProviderConnections({ provider: "claude" });
    expect(list).toHaveLength(before);
    const after = await db.getProviderConnectionById(old.id);
    expect(after).toMatchObject({
      name: "QUI21 - work",
      priority: 3,
      isActive: false,
      accessToken: "new-access",
      refreshToken: "new-refresh",
      testStatus: "active",
      lastError: null,
      providerSpecificData: { proxyPoolId: "pool-1" },
    });
    expect(new Date(after.expiresAt).getTime()).toBeGreaterThan(Date.now());
  });

  it("/poll (device code) with reconnectConnectionId refreshes tokens in place", async () => {
    const old = await seedExpired("github", "my-copilot", 2);

    const res = await post("github", "poll", { deviceCode: "d", reconnectConnectionId: old.id });
    expect(res.status).toBe(200);
    expect(res.body.connection.id).toBe(old.id);

    const after = await db.getProviderConnectionById(old.id);
    expect(after).toMatchObject({ name: "my-copilot", priority: 2, accessToken: "gh-new-access" });
    expect(await db.getProviderConnections({ provider: "github" })).toHaveLength(1);
  });

  it("rejects a reconnect id that belongs to another provider", async () => {
    const other = await seedExpired("gemini-cli", "g", 1);
    const res = await post("claude", "exchange", { ...exchangeBody, reconnectConnectionId: other.id });
    expect(res.status).toBe(404);
    expect((await db.getProviderConnectionById(other.id)).accessToken).toBe("old-access");
  });

  it("leaves an API-key connection of the same provider untouched", async () => {
    const apiKeyRow = await db.createProviderConnection({
      provider: "claude",
      authType: "apikey",
      name: "claude key",
      apiKey: "sk-ant-api03-keep",
    });
    const res = await post("claude", "exchange", { ...exchangeBody, reconnectConnectionId: apiKeyRow.id });
    expect(res.status).toBe(404);
    const after = await db.getProviderConnectionById(apiKeyRow.id);
    expect(after).toMatchObject({ authType: "apikey", apiKey: "sk-ant-api03-keep" });
    expect(after.accessToken).toBeUndefined();
  });

  it("marks the connection as reconnected so cached account identity is dropped", async () => {
    const old = await seedExpired("claude", "identity", 4);
    await post("claude", "exchange", { ...exchangeBody, reconnectConnectionId: old.id });
    const first = (await db.getProviderConnectionById(old.id)).providerSpecificData;
    await post("claude", "exchange", { ...exchangeBody, reconnectConnectionId: old.id });
    const second = (await db.getProviderConnectionById(old.id)).providerSpecificData;
    expect(first.proxyPoolId).toBe("pool-1");
    expect(first.reconnectEpoch).toEqual(expect.any(String));
    expect(second.reconnectEpoch).not.toBe(first.reconnectEpoch);
  });

  it.each([
    ["windsurf", "api_key"],
    ["trae", "oauth"],
  ])("%s exchange with reconnectConnectionId refreshes the same row", async (provider, authType) => {
    const old = await db.createProviderConnection({
      provider,
      authType,
      name: `${provider} account`,
      priority: 5,
      accessToken: "old-token",
    });
    const res = await post(provider, "exchange", { code: "pasted-token", reconnectConnectionId: old.id });
    expect(res.status).toBe(200);
    expect(res.body.connection.id).toBe(old.id);
    expect(await db.getProviderConnections({ provider })).toHaveLength(1);
    expect(await db.getProviderConnectionById(old.id)).toMatchObject({
      name: `${provider} account`,
      priority: 5,
      accessToken: "new-access",
    });
  });

  it("windsurf exchange refuses to reconnect a row with another auth type", async () => {
    const oauthRow = await db.createProviderConnection({
      provider: "windsurf",
      authType: "oauth",
      accessToken: "old-token",
    });
    const res = await post("windsurf", "exchange", { code: "pasted-token", reconnectConnectionId: oauthRow.id });
    expect(res.status).toBe(404);
    expect((await db.getProviderConnectionById(oauthRow.id)).accessToken).toBe("old-token");
  });

  it("pasted access-token exchange with reconnectConnectionId refreshes the same row", async () => {
    const old = await db.createProviderConnection({
      provider: "codex",
      authType: "access_token",
      name: "codex pasted",
      accessToken: "old-jwt",
    });
    const jwt = "eyJhbGciOiJub25lIn0.e30.sig";
    const res = await post("codex", "exchange", { code: jwt, reconnectConnectionId: old.id });
    expect(res.status).toBe(200);
    expect(res.body.connection.id).toBe(old.id);
    expect(await db.getProviderConnections({ provider: "codex" })).toHaveLength(1);
    expect(await db.getProviderConnectionById(old.id)).toMatchObject({ name: "codex pasted", accessToken: jwt });
  });

  it("xiaomi-mimo exchange with reconnectConnectionId refreshes the same row", async () => {
    const old = await db.createProviderConnection({
      provider: "xiaomi-mimo",
      authType: "oauth",
      name: "mimo account",
      accessToken: "old-mimo",
    });
    mimoSessions.set("mimo-state", {
      status: "done",
      result: { uid: "7", accessToken: "new-mimo", baseUrl: "https://api.xiaomimimo.com/v1" },
    });
    const res = await post("xiaomi-mimo", "exchange", { state: "mimo-state", reconnectConnectionId: old.id });
    expect(res.status).toBe(200);
    expect(res.body.connection.id).toBe(old.id);
    expect(await db.getProviderConnections({ provider: "xiaomi-mimo" })).toHaveLength(1);
    expect(await db.getProviderConnectionById(old.id)).toMatchObject({ name: "mimo account", accessToken: "new-mimo" });
  });

  it("without reconnectConnectionId still adds a new connection", async () => {
    const before = (await db.getProviderConnections({ provider: "claude" })).length;
    const res = await post("claude", "exchange", exchangeBody);
    expect(res.status).toBe(200);
    expect(await db.getProviderConnections({ provider: "claude" })).toHaveLength(before + 1);
  });
});
