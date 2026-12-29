import { once } from "node:events";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable, pipeline } from "node:stream";
import { pipeline as pipelineDone } from "node:stream/promises";
import zlib from "node:zlib";
import { inspectSecrets } from "@/lib/credentials/fields.js";
import {
  KEY_FILE,
  PREVIOUS_KEY_FILE,
  keyIdOf,
  parseKey,
  readKeyring,
  resetKeyringCache,
} from "@/lib/credentials/keyring.js";
import {
  atomicWriteOwnerOnly,
  backupFile,
  currentSchemaVersion,
  lockDownBackup,
  makeBackupDir,
  snapshotAndVerifyDb,
} from "./backup.js";
import { BackupFailure, describeForLog } from "./backupFailure.js";
import { getAdapter, resetAdapter } from "./driver.js";
import { CREDENTIAL_TABLES, KEY_ID_META } from "./helpers/credentialsSeal.js";
import { parseJson } from "./helpers/jsonCol.js";
import { latestVersion } from "./migrations/index.js";
import { DATA_FILE, DB_DIR } from "./paths.js";
import { TarError, packTar, readAll, readTar } from "./tar.js";
import { getAppVersion } from "../appVersion.js";

const ARCHIVE_FORMAT = "regent-backup";
const ARCHIVE_VERSION = 1;
const MANIFEST_NAME = "manifest.json";
const DB_ENTRY_NAME = "data.sqlite";
const KEY_ENTRY_NAME = "credentials.key";
const PREVIOUS_KEY_ENTRY_NAME = "credentials.key.previous";
const KEY_ENTRY_NAMES = [KEY_ENTRY_NAME, PREVIOUS_KEY_ENTRY_NAME];
const MAX_TEXT_ENTRY_BYTES = 1024 * 1024;
const FREE_SPACE_TO_LEAVE = 16 * 1024 * 1024;
const INDEX_BYTES_PER_ROW = 24;
const REQUIRED_TABLES = ["_meta", "settings", "providerConnections", "apiKeys", "combos"];
const STAGE_PREFIX = "restore-";
const OWN_STAGE_PREFIX = `${STAGE_PREFIX}${crypto.randomBytes(6).toString("hex")}-`;

function damaged(detail) {
  return new BackupFailure("damaged", detail);
}

function foreign(detail) {
  return new BackupFailure("foreign", detail);
}

function removeDir(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    console.warn(`[DB][archive] Could not remove ${dir}: ${error.code}`);
  }
}

async function* hashing(content, hash) {
  for await (const chunk of content) {
    hash.update(chunk);
    yield chunk;
  }
}

async function sha256Of(content) {
  const hash = crypto.createHash("sha256");
  for await (const chunk of content) hash.update(chunk);
  return hash.digest("hex");
}

function parseEnvPreviousKeys() {
  return String(process.env.CREDENTIALS_KEY_PREVIOUS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => parseKey(s, "CREDENTIALS_KEY_PREVIOUS"));
}

function fromOwnKeys(read) {
  try {
    return read();
  } catch (error) {
    throw new BackupFailure("ownKey", error.message);
  }
}

function keyFileText(keys) {
  return Buffer.from(keys.map((key) => `${key.toString("base64")}\n`).join(""), "utf8");
}

function keyEntries() {
  const { current, currentId, keys } = fromOwnKeys(readKeyring);
  if (!current) {
    throw new BackupFailure("ownKey", `no key found: set CREDENTIALS_KEY or restore ${KEY_FILE}`);
  }
  const previous = [...keys].filter(([id]) => id !== currentId).map(([, key]) => key);
  const entries = [{ name: KEY_ENTRY_NAME, data: keyFileText([current]) }];
  if (previous.length) {
    entries.push({ name: PREVIOUS_KEY_ENTRY_NAME, data: keyFileText(previous) });
  }
  return entries;
}

function bufferEntry({ name, data }) {
  return {
    name,
    size: data.length,
    sha256: crypto.createHash("sha256").update(data).digest("hex"),
    content: [data],
  };
}

async function fileEntry(name, filePath) {
  const sha256 = await sha256Of(fs.createReadStream(filePath));
  const content = fs.createReadStream(filePath);
  await once(content, "open");
  return { name, size: fs.statSync(filePath).size, sha256, content };
}

function manifestEntry(adapter, entries) {
  const manifest = {
    format: ARCHIVE_FORMAT,
    version: ARCHIVE_VERSION,
    appVersion: getAppVersion(),
    schemaVersion: currentSchemaVersion(adapter),
    createdAt: new Date().toISOString(),
    files: Object.fromEntries(entries.map(({ name, size, sha256 }) => [name, { size, sha256 }])),
  };
  return bufferEntry({
    name: MANIFEST_NAME,
    data: Buffer.from(`${JSON.stringify(manifest, null, 2)}\n`, "utf8"),
  });
}

async function openDbSnapshot(adapter) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-backup-"));
  try {
    return await fileEntry(DB_ENTRY_NAME, snapshotAndVerifyDb(adapter, dir));
  } finally {
    removeDir(dir);
  }
}

export async function createBackupArchive() {
  const adapter = await getAdapter();
  const keys = keyEntries().map(bufferEntry);
  const db = await openDbSnapshot(adapter);
  const entries = [db, ...keys];
  const tar = Readable.from(packTar([manifestEntry(adapter, entries), ...entries]));
  return pipeline(tar, zlib.createGzip(), () => {
    if (db.content.errored) {
      console.error(`[DB][archive] Backup broke off: ${describeForLog(db.content.errored)}`);
    }
    db.content.destroy();
  });
}

function parseManifest(data) {
  let manifest;
  try {
    manifest = JSON.parse(data.toString("utf8"));
  } catch {
    throw damaged("the manifest is not JSON");
  }
  if (manifest?.format !== ARCHIVE_FORMAT || !Number.isInteger(manifest.version)) {
    throw foreign("the manifest is not a Regent backup's");
  }
  if (manifest.version > ARCHIVE_VERSION || manifest.schemaVersion > latestVersion()) {
    throw new BackupFailure(
      "newer",
      `format ${manifest.version}, database version ${Number(manifest.schemaVersion)}; this Regent knows ${ARCHIVE_VERSION} and ${latestVersion()}`,
    );
  }
  if (!Number.isInteger(manifest.schemaVersion) || manifest.schemaVersion < 0) {
    throw damaged("the manifest has no valid database version");
  }
  if (!manifest.files?.[DB_ENTRY_NAME]) throw damaged("the manifest lists no database");
  return manifest;
}

async function readTextEntry({ name, size, content }) {
  if (size > MAX_TEXT_ENTRY_BYTES) throw damaged(`${name} is ${size} bytes`);
  return readAll(content);
}

async function readManifest(entries) {
  let first;
  try {
    first = (await entries.next()).value;
  } catch (error) {
    throw error instanceof TarError ? foreign(error.message) : error;
  }
  if (first?.name !== MANIFEST_NAME) throw foreign("the archive doesn't start with a manifest");
  return parseManifest(await readTextEntry(first));
}

function sizeOnDisk(file) {
  return fs.statSync(file, { throwIfNoEntry: false })?.size ?? 0;
}

function requireRoomFor(newBytes) {
  const { bavail, bsize } = fs.statfsSync(DB_DIR);
  const free = bavail * bsize;
  const safetyCopy = sizeOnDisk(DATA_FILE) + sizeOnDisk(`${DATA_FILE}-wal`);
  const needed = newBytes + safetyCopy + FREE_SPACE_TO_LEAVE;
  if (needed > free) {
    throw new BackupFailure(
      "diskFull",
      `a restore needs ${needed} bytes in ${DB_DIR}, ${free} are free`,
    );
  }
}

async function writeUntilClosed(content, file) {
  const closed = new Promise((resolve) => file.once("close", resolve));
  try {
    await pipelineDone(content, file);
  } finally {
    await closed;
  }
}

async function stageEntries(tar, dbPath) {
  const entries = readTar(tar);
  const { files } = await readManifest(entries);
  const keyFiles = new Map();
  const received = new Set();
  for await (const { name, size, content } of entries) {
    const isDb = name === DB_ENTRY_NAME;
    if ((!isDb && !KEY_ENTRY_NAMES.includes(name)) || received.has(name)) {
      throw damaged("the archive has an unexpected entry");
    }
    if (files[name]?.size !== size) throw damaged(`${name} is not the size the manifest gives`);
    const hash = crypto.createHash("sha256");
    const hashed = { name, size, content: hashing(content, hash) };
    if (isDb) {
      requireRoomFor(size);
      await writeUntilClosed(
        hashed.content,
        fs.createWriteStream(dbPath, { flags: "wx", mode: 0o600, flush: true }),
      );
    } else {
      keyFiles.set(name, await readTextEntry(hashed));
    }
    if (files[name].sha256 !== hash.digest("hex")) throw damaged(`${name} fails its checksum`);
    received.add(name);
  }
  if (Object.keys(files).some((name) => !received.has(name))) {
    throw damaged("the archive lacks an entry the manifest lists");
  }
  return keyFiles;
}

function asArchiveFailure(error) {
  if (error instanceof TarError) return damaged(error.message);
  if (!String(error.code).startsWith("Z_")) return error;
  if (error.message === "incorrect header check") return foreign("the file is not gzip");
  return damaged(`gzip: ${error.message}`);
}

async function* refusingEmpty(source) {
  let size = 0;
  for await (const chunk of source) {
    size += chunk.length;
    yield chunk;
  }
  if (size === 0) throw damaged("the file is empty");
}

async function unpackArchive(source, dbPath) {
  try {
    return await pipelineDone(refusingEmpty(source), zlib.createGunzip(), (tar) =>
      stageEntries(tar, dbPath),
    );
  } catch (error) {
    throw asArchiveFailure(error);
  }
}

function openStagedDb(adapter, dbPath) {
  if (adapter.driver !== "sql.js") {
    adapter.exec(`ATTACH DATABASE '${dbPath.replace(/'/g, "''")}' AS restore_stage`);
    return {
      schema: "restore_stage",
      all: (sql) => adapter.all(sql),
      close: () => adapter.exec("DETACH DATABASE restore_stage"),
    };
  }
  const staged = new adapter.raw.constructor(fs.readFileSync(dbPath));
  return {
    schema: "main",
    all(sql) {
      const statement = staged.prepare(sql);
      try {
        const rows = [];
        while (statement.step()) rows.push(statement.getAsObject());
        return rows;
      } finally {
        statement.free();
      }
    },
    close: () => staged.close(),
  };
}

function credentialKeyIdsIn({ schema, all }) {
  const [integrity] = all(`PRAGMA ${schema}.integrity_check`);
  if (Object.values(integrity)[0] !== "ok") throw damaged("the database fails its integrity check");
  const tables = new Set(
    all(`SELECT name FROM ${schema}.sqlite_master WHERE type='table'`).map((row) => row.name),
  );
  if (REQUIRED_TABLES.some((table) => !tables.has(table))) {
    throw foreign("the database lacks Regent's tables");
  }
  const keyIds = new Set(
    all(`SELECT value FROM ${schema}._meta WHERE key = '${KEY_ID_META}'`)
      .map((row) => row.value)
      .filter(Boolean),
  );
  for (const { table, column } of CREDENTIAL_TABLES) {
    if (!tables.has(table)) continue;
    for (const { data } of all(`SELECT ${column} AS data FROM ${schema}.${table}`)) {
      for (const id of inspectSecrets(parseJson(data, {})).keyIds) keyIds.add(id);
    }
  }
  return keyIds;
}

function inspectStagedDb(adapter, dbPath) {
  let staged;
  try {
    staged = openStagedDb(adapter, dbPath);
    return credentialKeyIdsIn(staged);
  } catch (error) {
    if (error instanceof BackupFailure) throw error;
    throw damaged(`the database can't be read (${error.code ?? error.name})`);
  } finally {
    staged?.close();
  }
}

const INDEXES_THE_STAGE_LACKS = `
  SELECT sql, tbl_name AS tableName, (
    SELECT group_concat('TOTAL(LENGTH(CAST("' || name || '" AS BLOB)))', '+') FROM pragma_index_info(live.name)
  ) || '+ COUNT(*) * ${INDEX_BYTES_PER_ROW} AS "' || name || '"' AS sizeColumn FROM main.sqlite_master AS live
  WHERE type = 'index' AND sql IS NOT NULL
    AND name NOT IN (SELECT name FROM restore_stage.sqlite_master)
    AND NOT EXISTS (
      SELECT 1 FROM pragma_index_info(live.name) AS indexed
      WHERE indexed.name NOT IN (SELECT name FROM pragma_table_info(live.tbl_name, 'restore_stage'))
    )`;

function requireRoomForIndexes(indexes, { all }) {
  const sizes = [...new Set(indexes.map((index) => index.tableName))].flatMap((table) => {
    const ofTable = indexes.filter((index) => index.tableName === table);
    const columns = ofTable.map((index) => index.sizeColumn).join(", ");
    return Object.values(all(`SELECT ${columns} FROM restore_stage."${table}"`)[0]);
  });
  const largestSort = Math.max(0, ...sizes);
  requireRoomFor(sizes.reduce((sum, size) => sum + size, largestSort));
}

function indexStagedDbWithoutFillingMemory(adapter, dbPath) {
  if (adapter.driver === "sql.js") return;
  const staged = openStagedDb(adapter, dbPath);
  adapter.exec("PRAGMA temp_store = FILE");
  try {
    const indexes = staged.all(INDEXES_THE_STAGE_LACKS);
    requireRoomForIndexes(indexes, staged);
    for (const { sql } of indexes) {
      adapter.exec(sql.replace(/^(CREATE (?:UNIQUE )?INDEX )/i, "$1restore_stage."));
    }
  } finally {
    adapter.exec("PRAGMA temp_store = MEMORY");
    staged.close();
  }
}

function archivedKeyIds(keyFiles) {
  const ids = [];
  for (const [name, data] of keyFiles) {
    const lines = data
      .toString("utf8")
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line && !line.startsWith("#"));
    if (name === KEY_ENTRY_NAME && lines.length === 0) throw damaged(`${name} is empty`);
    try {
      ids.push(...lines.map((line) => keyIdOf(parseKey(line, name))));
    } catch (error) {
      throw damaged(error.message);
    }
  }
  return ids;
}

function keyIdsAfterRestore(keyFiles) {
  const archived = archivedKeyIds(keyFiles);
  if (process.env.CREDENTIALS_KEY) return new Set(fromOwnKeys(readKeyring).keys.keys());
  return new Set([...archived, ...fromOwnKeys(parseEnvPreviousKeys).map(keyIdOf)]);
}

function requireKeysFor(neededIds, availableIds) {
  const missing = [...neededIds].filter((id) => !availableIds.has(id));
  if (missing.length) {
    throw new BackupFailure("otherKey", `the backup needs key id ${missing.join(", ")}`);
  }
}

function snapshotCurrentInstance(adapter) {
  const snapshotDir = makeBackupDir("pre-restore");
  try {
    snapshotAndVerifyDb(adapter, snapshotDir, { mode: "full" });
    backupFile(KEY_FILE, snapshotDir, KEY_ENTRY_NAME);
    backupFile(PREVIOUS_KEY_FILE, snapshotDir, PREVIOUS_KEY_ENTRY_NAME);
  } catch (error) {
    removeDir(snapshotDir);
    throw error;
  }
  lockDownBackup(snapshotDir);
  return snapshotDir;
}

function replaceKeyFiles(keyFiles) {
  if (process.env.CREDENTIALS_KEY) return;
  const key = keyFiles.get(KEY_ENTRY_NAME);
  const previousKeys = keyFiles.get(PREVIOUS_KEY_ENTRY_NAME);
  if (key) atomicWriteOwnerOnly(KEY_FILE, key);
  if (previousKeys) atomicWriteOwnerOnly(PREVIOUS_KEY_FILE, previousKeys);
  else fs.rmSync(PREVIOUS_KEY_FILE, { force: true });
}

async function install(dbPath, keyFiles) {
  resetAdapter();
  for (const suffix of ["-wal", "-shm"]) fs.rmSync(`${DATA_FILE}${suffix}`, { force: true });
  replaceKeyFiles(keyFiles);
  fs.renameSync(dbPath, DATA_FILE);
  resetKeyringCache();
  await getAdapter();
}

function keyFilesIn(dir) {
  const names = KEY_ENTRY_NAMES.filter((name) => fs.existsSync(path.join(dir, name)));
  return new Map(names.map((name) => [name, fs.readFileSync(path.join(dir, name))]));
}

async function putBack(snapshotDir, cause) {
  const snapshotDb = path.join(snapshotDir, DB_ENTRY_NAME);
  try {
    await install(snapshotDb, keyFilesIn(snapshotDir));
  } catch (error) {
    const oldDb = fs.existsSync(snapshotDb) ? snapshotDb : DATA_FILE;
    throw new BackupFailure(
      "notUndone",
      `the database from before the restore is ${oldDb}, its keys are in ${snapshotDir}. The restore failed with ${describeForLog(cause)}. Putting the data back failed with ${describeForLog(error)}`,
    );
  }
  removeDir(snapshotDir);
}

function makeStageDir() {
  for (const name of fs.readdirSync(DB_DIR)) {
    const isLeftover = name.startsWith(STAGE_PREFIX) && !name.startsWith(OWN_STAGE_PREFIX);
    if (isLeftover) removeDir(path.join(DB_DIR, name));
  }
  return fs.mkdtempSync(path.join(DB_DIR, OWN_STAGE_PREFIX));
}

export async function restoreBackupArchive(source) {
  await getAdapter();
  const stageDir = makeStageDir();
  try {
    const dbPath = path.join(stageDir, DB_ENTRY_NAME);
    const keyFiles = await unpackArchive(source, dbPath);
    const adapter = await getAdapter();
    const neededKeyIds = inspectStagedDb(adapter, dbPath);
    requireKeysFor(neededKeyIds, keyIdsAfterRestore(keyFiles));
    indexStagedDbWithoutFillingMemory(adapter, dbPath);

    requireRoomFor(0);
    const snapshotDir = snapshotCurrentInstance(adapter);
    try {
      await install(dbPath, keyFiles);
    } catch (error) {
      await putBack(snapshotDir, error);
      throw error;
    }
    return { restored: true };
  } finally {
    removeDir(stageDir);
  }
}
