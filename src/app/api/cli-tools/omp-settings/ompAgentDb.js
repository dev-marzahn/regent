import { existsSync } from "fs";
import { betterSqliteCrashesOnThisNode } from "@/lib/db/helpers/betterSqliteSupport.js";
import { PROVIDER_KEY, PROVIDER_KEYS } from "@/shared/constants/brand.js";

const oldKeyMayRemain = (reason, cause) =>
  new Error(`Oh My Pi's agent.db may still hold an old API key: ${reason}`, { cause });

async function loadBetterSqlite() {
  if (betterSqliteCrashesOnThisNode()) throw new Error("better-sqlite3 crashes on Node.js 24");
  const { default: Database } = await import("better-sqlite3");
  new Database(":memory:").close();
  return Database;
}

async function loadSqlite() {
  if (process.versions.bun) return (await import("bun:sqlite")).Database;
  const builtIn = await import("node:sqlite").catch(() => null);
  if (builtIn) return builtIn.DatabaseSync;
  return loadBetterSqlite().catch((cause) => {
    throw oldKeyMayRemain(
      `no SQLite driver loads on Node.js ${process.versions.node}. Run the server on Node.js 22.13 or newer and try again`,
      cause,
    );
  });
}

function changeCredentials(db, change) {
  db.exec("PRAGMA busy_timeout = 500");
  const table = db
    .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'auth_credentials'")
    .get();
  if (table) change(db);
}

async function withCredentialsTable(dbPath, change) {
  if (!existsSync(dbPath)) return;
  const Database = await loadSqlite();
  let db;
  try {
    db = new Database(dbPath);
    changeCredentials(db, change);
  } catch (cause) {
    throw oldKeyMayRemain(`${cause.message}. Close Oh My Pi and try again`, cause);
  } finally {
    db?.close();
  }
}

function eraseRegentRows(db) {
  db.exec("PRAGMA secure_delete = ON");
  const erase = db.prepare("DELETE FROM auth_credentials WHERE provider = ?");
  for (const key of PROVIDER_KEYS) erase.run(key);
  const { busy } = db.prepare("PRAGMA wal_checkpoint(TRUNCATE)").get();
  if (busy) throw new Error("another program is using it");
}

export const removeRegentCredential = (dbPath) => withCredentialsTable(dbPath, eraseRegentRows);

export const setRegentCredential = (dbPath, { apiKey, baseUrl }) =>
  withCredentialsTable(dbPath, (db) => {
    eraseRegentRows(db);
    const now = Math.floor(Date.now() / 1000);
    try {
      db.prepare(
        "INSERT INTO auth_credentials (provider, credential_type, data, disabled_cause, identity_key, created_at, updated_at) VALUES (?, ?, ?, NULL, NULL, ?, ?)",
      ).run(PROVIDER_KEY, "api_key", JSON.stringify({ apiKey, baseUrl }), now, now);
    } catch (error) {
      console.log("Oh My Pi's agent.db took no copy of the key, models.yml has it:", error.message);
    }
  });
