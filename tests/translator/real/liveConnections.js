import { randomBytes } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterAll } from "vite-plus/test";
import { createTempDataDir } from "../../unit/helpers/libSharedDb.js";

const snapshotDir = process.env.RUN_REAL === "1" ? createTempDataDir("regent-live-") : null;
let reading = null;
let importing = null;

afterAll(async () => {
  if (importing) (await import("@/lib/db/driver.js")).resetAdapter();
  snapshotDir?.restore();
});

function requireSourceDir() {
  const dir = process.env.REAL_DATA_DIR;
  if (!dir) {
    throw new Error(
      "REAL_DATA_DIR is not set. Point it at the Regent data folder whose provider connections the live tests may use.",
    );
  }
  if (!existsSync(join(dir, "db", "data.sqlite"))) {
    throw new Error(`REAL_DATA_DIR=${dir} is not a Regent data folder: it has no db/data.sqlite.`);
  }
  return dir;
}

async function readSourceKeyring(sourceDir) {
  const { keyIdOf, parseKey } = await import("@/lib/credentials/keyring.js");
  const keysIn = (text = "", source) =>
    text
      .split(/[\n,]/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"))
      .map((line) => parseKey(line, source));
  const keysInFile = (name) => {
    const file = join(sourceDir, name);
    return existsSync(file) ? keysIn(readFileSync(file, "utf8"), file) : [];
  };
  const keys = [
    ...keysIn(process.env.CREDENTIALS_KEY, "CREDENTIALS_KEY"),
    ...keysIn(process.env.CREDENTIALS_KEY_PREVIOUS, "CREDENTIALS_KEY_PREVIOUS"),
    ...keysInFile("credentials.key"),
    ...keysInFile("credentials.key.previous"),
  ];
  return { keys: new Map(keys.map((key) => [keyIdOf(key), key])) };
}

async function readSource() {
  const sourceDir = requireSourceDir();
  const { openSecrets } = await import("@/lib/credentials/fields.js");
  const keyring = await readSourceKeyring(sourceDir);
  const source = new DatabaseSync(join(sourceDir, "db", "data.sqlite"), { readOnly: true });
  try {
    const rowsOf = (table, condition = "") =>
      source
        .prepare(`SELECT * FROM ${table} ${condition}`)
        .all()
        .map(({ data, ...columns }) => ({
          ...openSecrets(JSON.parse(data), { table, column: "data", id: columns.id }, keyring),
          ...columns,
          isActive: columns.isActive === 1,
        }));
    const providerConnections = rowsOf("providerConnections", "WHERE isActive = 1").map(
      (connection) => ({ ...connection, refreshToken: undefined }),
    );
    if (!providerConnections.length) throw missingConnection("any provider");
    return { providerConnections, proxyPools: rowsOf("proxyPools") };
  } finally {
    source.close();
  }
}

function sourceConnections() {
  reading ??= readSource().catch((error) => {
    snapshotDir?.restore();
    throw error;
  });
  return reading;
}

async function connectedProviders() {
  const { providerConnections } = await sourceConnections();
  return [...new Set(providerConnections.map(({ provider }) => provider))].sort((a, b) =>
    a.localeCompare(b),
  );
}

async function importSnapshot() {
  const connections = await sourceConnections();
  process.env.CREDENTIALS_KEY = randomBytes(32).toString("base64");
  const { importDb } = await import("@/lib/db/index.js");
  await importDb(connections);
}

function snapshotReady() {
  importing ??= importSnapshot();
  return importing;
}

function missingConnection(providers) {
  return new Error(
    `No active connection for ${providers} in REAL_DATA_DIR=${process.env.REAL_DATA_DIR}.`,
  );
}

export async function targetProviders() {
  const connected = await connectedProviders();
  const named = (process.env.REAL_PROVIDERS || "")
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  const missing = named.filter((name) => !connected.includes(name));
  if (missing.length) throw missingConnection(missing.join(", "));
  return named.length ? connected.filter((name) => named.includes(name)) : connected;
}

export async function getProviderCredentials(provider, excludedConnectionIds, model) {
  await snapshotReady();
  const auth = await import("@/sse/services/auth.js");
  const { getCredentialExpiryMs } = await import("open-sse/services/oauthCredentialManager.js");
  const credentials = await auth.getProviderCredentials(provider, excludedConnectionIds, model);
  if (!credentials && !(await connectedProviders()).includes(provider)) {
    throw missingConnection(provider);
  }
  const expiresAtMs = getCredentialExpiryMs(credentials);
  if (!credentials?.apiKey && expiresAtMs !== null && expiresAtMs <= Date.now()) {
    throw new Error(
      `The ${provider} access token in REAL_DATA_DIR has expired, and live tests never refresh it. Let Regent refresh it, then run again.`,
    );
  }
  return credentials;
}
