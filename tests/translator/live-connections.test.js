import { createHash } from "node:crypto";
import { existsSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { openIsolatedDb } from "../unit/helpers/libSharedDb.js";

const HOUR_MS = 60 * 60 * 1000;
const inOneHour = new Date(Date.now() + HOUR_MS).toISOString();
const oneHourAgo = new Date(Date.now() - HOUR_MS).toISOString();

let source;
let live;
let snapshotDir;

async function storeConnections(db) {
  const strictPool = await db.createProxyPool({
    name: "inactive strict pool",
    proxyUrl: "http://127.0.0.1:9",
    isActive: false,
    strictProxy: true,
  });
  await db.createProviderConnection({
    provider: "openai",
    authType: "apikey",
    name: "key",
    apiKey: "sk-live-test-api-key",
    providerSpecificData: { proxyPoolId: strictPool.id },
  });
  await db.createProviderConnection({
    provider: "claude",
    authType: "oauth",
    name: "account",
    accessToken: "live-test-access-token",
    refreshToken: "live-test-refresh-token",
    expiresAt: inOneHour,
  });
  await db.createProviderConnection({
    provider: "codex",
    authType: "oauth",
    name: "expired account",
    accessToken: "live-test-expired-token",
    expiresAt: oneHourAgo,
  });
  await db.createProviderConnection({
    provider: "vertex",
    authType: "apikey",
    name: "service account",
    apiKey: "live-test-service-account",
    accessToken: "live-test-minted-token",
    expiresAt: oneHourAgo,
  });
}

const sourceDigest = () =>
  createHash("sha256")
    .update(readFileSync(join(source.tempDir, "db", "data.sqlite")))
    .digest("hex");

beforeAll(async () => {
  source = await openIsolatedDb("live-source-");
  await storeConnections(source.db);
  source.adapter.exec("PRAGMA wal_checkpoint(TRUNCATE)");
  delete global._dbAdapter;
  delete global._credentialsKeyring;
  vi.resetModules();
  vi.stubEnv("RUN_REAL", "1");
  vi.stubEnv("CREDENTIALS_KEY", undefined);
  live = await import("./real/liveConnections.js");
  snapshotDir = process.env.DATA_DIR;
});

beforeEach(() => {
  vi.stubEnv("REAL_DATA_DIR", source.tempDir);
  vi.stubEnv("REAL_PROVIDERS", "");
});

afterAll(() => {
  source.adapter.close();
  source.close();
  rmSync(snapshotDir, { recursive: true, force: true });
  vi.unstubAllEnvs();
});

describe("connections for the live translator tests", () => {
  it("come from the named folder, without refresh tokens, and leave its database unchanged", async () => {
    const before = sourceDigest();

    expect(await live.targetProviders()).toEqual(["claude", "codex", "openai", "vertex"]);
    const openai = await live.getProviderCredentials("openai", new Set(), "gpt-5");
    expect(openai.apiKey).toBe("sk-live-test-api-key");
    const claude = await live.getProviderCredentials("claude", new Set(), "claude-sonnet-4-6");
    expect(claude.accessToken).toBe("live-test-access-token");
    expect(claude.refreshToken).toBeUndefined();
    expect(sourceDigest()).toBe(before);
  });

  it("never leave over the direct IP when their strict proxy pool is inactive", async () => {
    const { providerSpecificData } = await live.getProviderCredentials(
      "openai",
      new Set(),
      "gpt-5",
    );
    expect(providerSpecificData.strictProxy).toBe(true);
    expect(providerSpecificData.connectionProxyEnabled).toBe(false);
  });

  it("fail when a provider named in REAL_PROVIDERS is not connected, and stay usable", async () => {
    vi.stubEnv("REAL_PROVIDERS", "openai,kiro");
    await expect(live.targetProviders()).rejects.toThrow("No active connection for kiro");
    expect(existsSync(snapshotDir)).toBe(true);
  });

  it("fail when an access token has expired, since a live run never refreshes it", async () => {
    await expect(live.getProviderCredentials("codex", new Set(), "gpt-5")).rejects.toThrow(
      "codex access token in REAL_DATA_DIR has expired",
    );
  });

  it("ignore an expired access token when the connection has an API key", async () => {
    const vertex = await live.getProviderCredentials("vertex", new Set(), "gemini-3-pro");
    expect(vertex.apiKey).toBe("live-test-service-account");
  });
});

describe("live translator tests without a named folder", () => {
  let unnamed;
  let unusedSnapshotDir;

  beforeAll(async () => {
    vi.resetModules();
    unnamed = await import("./real/liveConnections.js");
    unusedSnapshotDir = process.env.DATA_DIR;
  });

  it("fail and leave no temp folder behind", async () => {
    vi.stubEnv("REAL_DATA_DIR", "");
    expect(unusedSnapshotDir).not.toBe(snapshotDir);

    await expect(unnamed.targetProviders()).rejects.toThrow("REAL_DATA_DIR is not set");
    await expect(unnamed.getProviderCredentials("openai", new Set(), "gpt-5")).rejects.toThrow(
      "REAL_DATA_DIR is not set",
    );
    expect(existsSync(unusedSnapshotDir)).toBe(false);
  });
});
