const { existsSync, readFileSync } = require("node:fs");
const { PROVIDER_KEY, PROVIDER_KEYS } = require("./brand");

const oldKeyMayRemain = (reason, cause) =>
  new Error(`Oh My Pi's agent.db may still hold an old API key: ${reason}`, { cause });

const importBetterSqlite = async () => (await import("better-sqlite3")).default;

async function loadWorkingDriver(loadBetterSqlite) {
  const Database = await loadBetterSqlite();
  new Database(":memory:").close();
  return Database;
}

async function loadSqlite(loadBetterSqlite) {
  if (process.versions.bun) return (await import("bun:sqlite")).Database;
  const builtIn = await import("node:sqlite").catch(() => null);
  if (builtIn) return builtIn.DatabaseSync;
  return loadWorkingDriver(loadBetterSqlite).catch((cause) => {
    throw oldKeyMayRemain(
      `no SQLite driver loads on Node.js ${process.versions.node}. Use Node.js 22.13 or newer and try again`,
      cause,
    );
  });
}

function changeCredentials(db, change) {
  db.exec("PRAGMA busy_timeout = 500");
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'auth_credentials'")
    .get();
  return table && change(db);
}

async function withCredentialsTable(dbPath, change, loadBetterSqlite = importBetterSqlite) {
  if (!existsSync(dbPath)) return;
  const Database = await loadSqlite(loadBetterSqlite);
  let db;
  try {
    db = new Database(dbPath);
    return changeCredentials(db, change);
  } catch (cause) {
    throw oldKeyMayRemain(`${cause.message}. Close Oh My Pi and try again`, cause);
  } finally {
    db?.close();
  }
}

const storesRegentRow = (db) =>
  PROVIDER_KEYS.some((key) =>
    db.prepare("SELECT 1 FROM auth_credentials WHERE provider = ? LIMIT 1").get(key),
  );

const holdsDeletedRegentRow = (dbPath) =>
  [dbPath, `${dbPath}-wal`]
    .filter((file) => existsSync(file))
    .map((file) => readFileSync(file))
    .some((bytes) => PROVIDER_KEYS.some((key) => bytes.includes(`${key}api_key`)));

function eraseRegentRows(db, dbPath) {
  if (!storesRegentRow(db) && !holdsDeletedRegentRow(dbPath)) return false;
  db.exec("PRAGMA secure_delete = ON");
  const erase = db.prepare("DELETE FROM auth_credentials WHERE provider = ?");
  const erasedRows = PROVIDER_KEYS.map((key) => Number(erase.run(key).changes));
  const { busy } = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  if (busy) throw new Error("another program is using it");
  return erasedRows.some((count) => count > 0);
}

const removeRegentCredential = (dbPath, loadBetterSqlite) =>
  withCredentialsTable(dbPath, (db) => eraseRegentRows(db, dbPath), loadBetterSqlite);

const setRegentCredential = (dbPath, { apiKey, baseUrl }) =>
  withCredentialsTable(dbPath, (db) => {
    eraseRegentRows(db, dbPath);
    const now = Math.floor(Date.now() / 1000);
    try {
      db.prepare(
        "INSERT INTO auth_credentials (provider, credential_type, data, disabled_cause, identity_key, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, ?, ?)",
      ).run(PROVIDER_KEY, "api_key", JSON.stringify({ apiKey, baseUrl }), now, now);
    } catch (error) {
      console.log("Oh My Pi's agent.db took no copy of the key, models.yml has it:", error.message);
    }
  });

module.exports = { removeRegentCredential, setRegentCredential };
