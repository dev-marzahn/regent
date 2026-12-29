import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Readable } from "node:stream";
import zlib from "node:zlib";
import { packTar, readAll, readTar } from "@/lib/db/tar.js";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

let tempRoots = [];

function makeTempDir(prefix) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tempRoots.push(dir);
  return dir;
}

function closeActiveDb() {
  try {
    global._dbAdapter?.instance?.close?.();
  } catch {}
  delete global._dbAdapter;
  delete global._credentialsKeyring;
}

async function bootIn(dataDir, env = {}) {
  closeActiveDb();
  process.env.DATA_DIR = dataDir;
  if (env.CREDENTIALS_KEY === undefined) delete process.env.CREDENTIALS_KEY;
  else process.env.CREDENTIALS_KEY = env.CREDENTIALS_KEY;
  delete process.env.CREDENTIALS_KEY_PREVIOUS;
  vi.resetModules();
  const driver = await import("@/lib/db/driver.js");
  const db = await import("@/lib/db/index.js");
  const archive = await import("@/lib/db/archive.js");
  const adapter = await driver.getAdapter();
  return { adapter, db, archive };
}

async function downloadedArchive({ archive }) {
  return readAll(await archive.createBackupArchive());
}

async function buildTarGz(entries) {
  const sized = entries.map(({ name, data }) => ({ name, size: data.length, content: [data] }));
  return zlib.gzipSync(await readAll(packTar(sized)));
}

function fakeFreeSpace(bytes) {
  vi.spyOn(fs, "statfsSync").mockReturnValue({ bavail: bytes, bsize: 1 });
}

function stagesIn(dataDir) {
  return fs.readdirSync(path.join(dataDir, "db")).filter((name) => name.startsWith("restore-"));
}

function fakeDisk(dataDir, room) {
  vi.spyOn(fs, "statfsSync").mockImplementation(() => {
    const staged = stagesIn(dataDir).map((stage) =>
      fs.statSync(path.join(dataDir, "db", stage, "data.sqlite"), { throwIfNoEntry: false }),
    );
    const used = staged.reduce((sum, file) => sum + (file?.size ?? 0), 0);
    return { bavail: room - used, bsize: 1 };
  });
}

function holdStagedFile() {
  const { open, rmSync } = fs;
  const requested = Promise.withResolvers();
  let createHeldFile = () => {};
  vi.spyOn(fs, "open").mockImplementation((file, flags, mode, done) => {
    if (!isStagedDb(file)) return open(file, flags, mode, done);
    createHeldFile = () => {
      createHeldFile = () => {};
      done(null, fs.openSync(file, flags, mode));
    };
    requested.resolve();
  });
  vi.spyOn(fs, "rmSync").mockImplementation((target, options) => {
    if (!path.basename(target).startsWith("restore-")) return rmSync(target, options);
    const emptied = fs.readdirSync(target);
    for (const name of emptied) rmSync(path.join(target, name), options);
    createHeldFile();
    fs.rmdirSync(target);
  });
  return { requested: requested.promise, create: () => createHeldFile() };
}

function isStagedDb(file) {
  return path.basename(path.dirname(String(file))).startsWith("restore-");
}

function addUsageRows({ adapter }, count) {
  adapter.exec(`
    WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < ${count})
    INSERT INTO usageHistory(timestamp, provider, model, connectionId, apiKey)
    SELECT '2026-01-01T00:00:00.' || i, 'openai', 'gpt-4o-mini', hex(zeroblob(18)), 'key:' || i FROM n`);
}

async function unpackedDbSize(archiveBuf) {
  const tar = Readable.from([zlib.gunzipSync(archiveBuf)]);
  for await (const { name, size, content } of readTar(tar)) {
    if (name === "data.sqlite") return size;
    await readAll(content);
  }
}

function safetyCopiesIn(dataDir) {
  return fs
    .readdirSync(path.join(dataDir, "db", "backups"))
    .filter((name) => name.startsWith("pre-restore-"));
}

async function bootWithConnection(dataDir, name, env) {
  const instance = await bootIn(dataDir, env);
  await instance.db.createProviderConnection({
    provider: "openai",
    authType: "apikey",
    name,
    apiKey: "sk-live-FAKE-untouched-01",
  });
  return instance;
}

async function connectionNames({ db }) {
  return (await db.getProviderConnections()).map((connection) => connection.name);
}

function buildSignedArchive(filesMap, manifestOverrides = {}) {
  const files = {};
  const entries = [];
  for (const [name, data] of Object.entries(filesMap)) {
    const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
    files[name] = {
      size: buf.length,
      sha256: crypto.createHash("sha256").update(buf).digest("hex"),
    };
    entries.push({ name, data: buf });
  }
  const manifest = {
    format: "regent-backup",
    version: 1,
    appVersion: "102.9.0",
    schemaVersion: 6,
    createdAt: new Date().toISOString(),
    files,
    ...manifestOverrides,
  };
  return buildTarGz([
    { name: "manifest.json", data: Buffer.from(JSON.stringify(manifest)) },
    ...entries,
  ]);
}

async function buildUnopenableArchive({ adapter }) {
  const brokenDb = path.join(makeTempDir("regent-bak-broken-"), "broken.sqlite");
  adapter.exec(`ATTACH DATABASE '${brokenDb}' AS broken`);
  adapter.exec(`
    CREATE TABLE broken._meta(key TEXT, value TEXT);
    CREATE VIEW broken.usageHistory AS SELECT 1 AS id;
    CREATE TABLE broken.settings(id INTEGER, data TEXT);
    CREATE TABLE broken.providerConnections(id TEXT, data TEXT);
    CREATE TABLE broken.apiKeys(id TEXT);
    CREATE TABLE broken.combos(id TEXT);
  `);
  adapter.exec("DETACH DATABASE broken");
  return buildSignedArchive({
    "data.sqlite": fs.readFileSync(brokenDb),
    "credentials.key": `${crypto.randomBytes(32).toString("base64")}\n`,
  });
}

function fileMode(filePath) {
  return fs.statSync(filePath).mode & 0o777;
}

beforeEach(() => {
  tempRoots = [];
});

afterEach(() => {
  vi.restoreAllMocks();
  closeActiveDb();
  delete process.env.CREDENTIALS_KEY;
  delete process.env.CREDENTIALS_KEY_PREVIOUS;
  for (const dir of tempRoots) {
    try {
      fs.rmSync(dir, { recursive: true, force: true });
    } catch {}
  }
});

describe("backup archive create and restore", () => {
  it("restores providers, keys, combos, budgets, settings, the redeploy hook, email secrets and usage into an empty instance with 0600 permissions", async () => {
    const sourceDir = makeTempDir("regent-bak-src-");
    const targetDir = makeTempDir("regent-bak-dst-");

    const src = await bootIn(sourceDir);
    const hookAndEmailSecrets = {
      updateWebhookUrl: "https://deploy.example.com/hook?token=FAKE-hook-01",
      updateWebhookToken: "FAKE-hook-bearer-01",
      notifySmtpPassword: "FAKE-smtp-secret-value-01",
      notifyResendKey: "re_FAKE_resend_01",
    };
    await src.db.updateSettings({ requireLogin: true, ...hookAndEmailSecrets });
    const conn1 = await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "OpenAI Primary",
      apiKey: "sk-live-FAKE-backup-key-01",
    });
    const conn2 = await src.db.createProviderConnection({
      provider: "claude",
      authType: "oauth",
      name: "Claude OAuth",
      accessToken: "FAKE-access-token-01",
      refreshToken: "FAKE-refresh-token-01",
    });
    const key1 = await src.db.createApiKey("Team Key", "machine-1");
    const combo1 = await src.db.createCombo({
      name: "fast-route",
      models: ["openai/gpt-4o-mini", "claude/claude-sonnet-4-5"],
    });
    const now = new Date().toISOString();
    src.adapter.run("INSERT OR REPLACE INTO budgets(scope, data, updatedAt) VALUES(?, ?, ?)", [
      "global",
      JSON.stringify({ enabled: true, dailyLimit: 25, hardStop: true }),
      now,
    ]);
    src.adapter.run("INSERT OR REPLACE INTO budgets(scope, data, updatedAt) VALUES(?, ?, ?)", [
      `key:${key1.id}`,
      JSON.stringify({ enabled: true, dailyLimit: 5, hardStop: false }),
      now,
    ]);
    await src.db.saveRequestUsage({
      provider: "openai",
      model: "gpt-4o-mini",
      connectionId: conn1.id,
      apiKey: key1.key,
      tokens: { prompt_tokens: 120, completion_tokens: 45 },
      cost: 0.0042,
      status: "ok",
    });

    const sourceExport = await src.db.exportDb();
    const sourceUsage = src.adapter.all(
      "SELECT provider, model, connectionId, promptTokens, completionTokens, cost, status FROM usageHistory ORDER BY id",
    );
    const sourceDaily = src.adapter.all("SELECT dateKey, data FROM usageDaily ORDER BY dateKey");
    const sourceBudgets = src.adapter.all("SELECT scope, data FROM budgets ORDER BY scope");

    const archiveBuf = await downloadedArchive(src);

    const dst = await bootIn(targetDir);
    const res = await dst.archive.restoreBackupArchive([archiveBuf]);
    expect(res).toEqual({ restored: true });

    const reopened = await bootIn(targetDir);
    const restoredExport = await reopened.db.exportDb();
    const restoredUsage = reopened.adapter.all(
      "SELECT provider, model, connectionId, promptTokens, completionTokens, cost, status FROM usageHistory ORDER BY id",
    );
    const restoredDaily = reopened.adapter.all(
      "SELECT dateKey, data FROM usageDaily ORDER BY dateKey",
    );
    const restoredBudgets = reopened.adapter.all("SELECT scope, data FROM budgets ORDER BY scope");

    expect(restoredExport.providerConnections).toEqual(sourceExport.providerConnections);
    expect(restoredExport.providerConnections.find((c) => c.id === conn1.id).apiKey).toBe(
      "sk-live-FAKE-backup-key-01",
    );
    expect(restoredExport.providerConnections.find((c) => c.id === conn2.id).refreshToken).toBe(
      "FAKE-refresh-token-01",
    );
    expect(restoredExport.apiKeys).toEqual(sourceExport.apiKeys);
    expect(restoredExport.combos.map((c) => c.id)).toEqual([combo1.id]);
    expect(restoredExport.combos).toEqual(sourceExport.combos);
    const restoredSettings = await reopened.db.getSettings();
    expect(restoredSettings).toMatchObject(hookAndEmailSecrets);
    expect(restoredBudgets).toEqual(sourceBudgets);
    expect(restoredUsage).toEqual(sourceUsage);
    expect(restoredDaily).toEqual(sourceDaily);

    if (process.platform !== "win32") {
      expect(fileMode(path.join(targetDir, "db", "data.sqlite"))).toBe(0o600);
      expect(fileMode(path.join(targetDir, "credentials.key"))).toBe(0o600);
    }
  });

  it("snapshots the current instance before overwriting it on restore", async () => {
    const sourceDir = makeTempDir("regent-bak-snap-src-");
    const targetDir = makeTempDir("regent-bak-snap-dst-");

    const src = await bootIn(sourceDir);
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "From Backup",
      apiKey: "sk-live-FAKE-from-backup-01",
    });
    const archiveBuf = await downloadedArchive(src);

    const dst = await bootIn(targetDir);
    await dst.db.createProviderConnection({
      provider: "anthropic",
      authType: "apikey",
      name: "Existing Before Restore",
      apiKey: "sk-ant-FAKE-existing-01",
    });
    dst.adapter.run(
      "INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES(?, ?, ?, ?, ?, ?, ?)",
      ["rd-1", new Date().toISOString(), "anthropic", "claude", "c1", "ok", "{}"],
    );

    await dst.archive.restoreBackupArchive([archiveBuf]);

    const conns = await dst.db.getProviderConnections();
    expect(conns.map((c) => c.name)).toEqual(["From Backup"]);

    const backupsDir = path.join(targetDir, "db", "backups");
    const preRestoreDirs = fs
      .readdirSync(backupsDir)
      .filter((name) => name.startsWith("pre-restore-"));
    expect(preRestoreDirs.length).toBe(1);

    const snapDir = path.join(backupsDir, preRestoreDirs[0]);
    const snapDbPath = path.join(snapDir, "data.sqlite");
    const snapKeyPath = path.join(snapDir, "credentials.key");
    expect(fs.existsSync(snapDbPath)).toBe(true);
    expect(fs.existsSync(snapKeyPath)).toBe(true);

    const reopened = await bootIn(targetDir);
    reopened.adapter.exec(`ATTACH DATABASE '${snapDbPath.replace(/'/g, "''")}' AS snap`);
    const snapDetails = reopened.adapter.all("SELECT id FROM snap.requestDetails");
    reopened.adapter.exec("DETACH DATABASE snap");
    expect(snapDetails.map((r) => r.id)).toEqual(["rd-1"]);

    if (process.platform !== "win32") {
      expect(fileMode(snapDir)).toBe(0o700);
      expect(fileMode(snapDbPath)).toBe(0o600);
      expect(fileMode(snapKeyPath)).toBe(0o600);
    }
  });

  it("refuses corrupt, tampered, foreign, and wrong-key archives while leaving the instance untouched", async () => {
    const sourceDir = makeTempDir("regent-bak-bad-src-");
    const liveDir = makeTempDir("regent-bak-bad-live-");

    const src = await bootIn(sourceDir);
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Source Conn",
      apiKey: "sk-live-FAKE-source-conn-01",
    });
    const validArchive = await downloadedArchive(src);
    src.adapter.checkpoint();
    const srcDbBytes = fs.readFileSync(path.join(sourceDir, "db", "data.sqlite"));

    const live = await bootIn(liveDir);
    await live.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Live Untouched",
      apiKey: "sk-live-FAKE-untouched-01",
    });

    const foreignTar = await buildTarGz([
      { name: "hello.txt", data: Buffer.from("not a regent backup") },
    ]);
    const traversal = await buildSignedArchive({
      "data.sqlite": srcDbBytes,
      "../credentials.key": "evil",
    });
    const wrongFormat = await buildSignedArchive(
      { "data.sqlite": srcDbBytes },
      { format: "other-app" },
    );
    const tamperedChecksum = await buildTarGz([
      {
        name: "manifest.json",
        data: Buffer.from(
          JSON.stringify({
            format: "regent-backup",
            version: 1,
            files: {
              "data.sqlite": { size: srcDbBytes.length, sha256: "0".repeat(64) },
            },
          }),
        ),
      },
      { name: "data.sqlite", data: srcDbBytes },
    ]);
    const nonSqliteDb = await buildSignedArchive({
      "data.sqlite": crypto.randomBytes(8192),
    });
    const wrongKey = crypto.randomBytes(32).toString("base64");
    const mismatchedKeyArchive = await buildSignedArchive({
      "data.sqlite": srcDbBytes,
      "credentials.key": `${wrongKey}\n`,
    });
    const corruptKeyArchive = await buildSignedArchive({
      "data.sqlite": srcDbBytes,
      "credentials.key": "not-a-valid-key\n",
    });

    const foreignDbPath = path.join(makeTempDir("regent-bak-foreign-db-"), "foreign.sqlite");
    live.adapter.exec(`ATTACH DATABASE '${foreignDbPath.replace(/'/g, "''")}' AS foreign_db`);
    live.adapter.exec("CREATE TABLE foreign_db.other_app(id INTEGER PRIMARY KEY)");
    live.adapter.exec("DETACH DATABASE foreign_db");
    const foreignSqliteArchive = await buildSignedArchive({
      "data.sqlite": fs.readFileSync(foreignDbPath),
    });

    const badTarChecksum = Buffer.from(zlib.gunzipSync(validArchive));
    badTarChecksum[10] ^= 0xff;
    const corruptChecksumTar = zlib.gzipSync(badTarChecksum);

    const manifestMissingEntry = await buildTarGz([
      {
        name: "manifest.json",
        data: Buffer.from(
          JSON.stringify({
            format: "regent-backup",
            version: 1,
            files: {
              "data.sqlite": { size: srcDbBytes.length, sha256: "0".repeat(64) },
              "credentials.key": { size: 1, sha256: "0".repeat(64) },
            },
          }),
        ),
      },
      { name: "data.sqlite", data: srcDbBytes },
    ]);

    const newerSchemaArchive = await buildSignedArchive(
      { "data.sqlite": srcDbBytes },
      { schemaVersion: 999 },
    );

    const kindByArchive = [
      [Buffer.alloc(0), "damaged"],
      [Buffer.from("plain text garbage"), "foreign"],
      [zlib.gzipSync(Buffer.from("not a tar archive")), "foreign"],
      [validArchive.subarray(0, validArchive.length / 2), "damaged"],
      [corruptChecksumTar, "foreign"],
      [foreignTar, "foreign"],
      [traversal, "damaged"],
      [wrongFormat, "foreign"],
      [newerSchemaArchive, "newer"],
      [manifestMissingEntry, "damaged"],
      [tamperedChecksum, "damaged"],
      [nonSqliteDb, "damaged"],
      [foreignSqliteArchive, "foreign"],
      [mismatchedKeyArchive, "otherKey"],
      [corruptKeyArchive, "damaged"],
    ];

    for (const [bad, kind] of kindByArchive) {
      await expect(live.archive.restoreBackupArchive([bad])).rejects.toMatchObject({ kind });
    }

    const conns = await live.db.getProviderConnections();
    expect(conns.map((c) => c.name)).toEqual(["Live Untouched"]);
    expect(conns[0].apiKey).toBe("sk-live-FAKE-untouched-01");
    expect(safetyCopiesIn(liveDir)).toEqual([]);
    expect(stagesIn(liveDir)).toEqual([]);
  });

  it("leaves no folder behind when the staged file is created after a cut-off backup has failed", async () => {
    const dataDir = makeTempDir("regent-bak-late-file-");
    const live = await bootWithConnection(dataDir, "Live Untouched");
    const archiveBuf = await buildSignedArchive({ "data.sqlite": crypto.randomBytes(8192) });
    const stagedFile = holdStagedFile();
    const { createGunzip } = zlib;
    vi.spyOn(zlib, "createGunzip").mockImplementation(() =>
      createGunzip().once("close", () => setImmediate(stagedFile.create)),
    );
    async function* cutOffOnceTheFileIsRequested() {
      yield archiveBuf.subarray(0, archiveBuf.length - 1024);
      await stagedFile.requested;
    }

    await expect(
      live.archive.restoreBackupArchive(cutOffOnceTheFileIsRequested()),
    ).rejects.toMatchObject({ kind: "damaged" });

    expect(stagesIn(dataDir)).toEqual([]);
    expect(await connectionNames(live)).toEqual(["Live Untouched"]);
  });

  it("leaves no folder behind when the disk fills up while the database is being written", async () => {
    const dataDir = makeTempDir("regent-bak-write-full-");
    const live = await bootWithConnection(dataDir, "Live Untouched");
    const archiveBuf = await buildSignedArchive({ "data.sqlite": crypto.randomBytes(8192) });
    const diskFull = Object.assign(new Error("write"), { code: "ENOSPC" });
    const failWrite = (...args) => {
      const done = args.at(-1);
      setImmediate(() => done(diskFull));
    };
    vi.spyOn(fs, "write").mockImplementation(failWrite);
    vi.spyOn(fs, "writev").mockImplementation(failWrite);

    await expect(live.archive.restoreBackupArchive([archiveBuf])).rejects.toBe(diskFull);

    expect(stagesIn(dataDir)).toEqual([]);
    expect(await connectionNames(live)).toEqual(["Live Untouched"]);
  });

  const slow = { tags: ["kind/slow", "feature/backup"] };
  it("backs up and restores a database larger than 256 MB", slow, async () => {
    const src = await bootWithConnection(makeTempDir("regent-bak-large-src-"), "Busy instance");
    for (let row = 0; row < 5; row++) {
      src.adapter.run(
        "INSERT INTO usageHistory(timestamp, provider, endpoint) VALUES(?, ?, hex(zeroblob(?)))",
        [`2026-01-0${row + 1}T00:00:00.000Z`, "openai", 28 * 1024 * 1024],
      );
    }
    const archiveBuf = await downloadedArchive(src);

    const dst = await bootIn(makeTempDir("regent-bak-large-dst-"));
    await dst.archive.restoreBackupArchive([archiveBuf]);
    expect(await connectionNames(dst)).toEqual(["Busy instance"]);
    const { getAdapter } = await import("@/lib/db/driver.js");
    const usage = (await getAdapter()).get(
      "SELECT COUNT(*) AS rows, SUM(length(endpoint)) AS bytes FROM usageHistory",
    );
    expect(usage).toEqual({ rows: 5, bytes: 5 * 56 * 1024 * 1024 });
  });

  it("restores a backup made by 102.12.0 on Node 20, which has no Array.fromAsync", async () => {
    if (Array.fromAsync) {
      vi.spyOn(Array, "fromAsync").mockImplementation(() => {
        throw new TypeError("Array.fromAsync is not a function");
      });
    }
    const madeBy102 = fs.createReadStream(
      path.join(import.meta.dirname, "fixtures", "backup-102.12.0.tar.gz"),
    );
    const dst = await bootIn(makeTempDir("regent-bak-102-"));
    await dst.archive.restoreBackupArchive(madeBy102);

    const [connection] = await dst.db.getProviderConnections();
    expect(connection).toMatchObject({ name: "Demo account", apiKey: "sk-live-FAKE-102-12-0" });
    expect((await dst.db.getApiKeys()).map((key) => key.name)).toEqual(["Demo key"]);
    expect((await dst.db.getCombos()).map((combo) => combo.name)).toEqual(["demo-route"]);
    const { getAdapter } = await import("@/lib/db/driver.js");
    const usage = (await getAdapter()).get("SELECT COUNT(*) AS rows FROM usageHistory");
    expect(usage.rows).toBe(3);
  });

  it("refuses a backup that unpacks to more than the disk can take before writing it", async () => {
    const dataDir = makeTempDir("regent-bak-full-");
    const live = await bootWithConnection(dataDir, "Live Untouched");
    const archiveBuf = await downloadedArchive(live);
    const createWriteStream = vi.spyOn(fs, "createWriteStream");

    fakeFreeSpace(10 * 1024 * 1024);
    const { failureKind } = await import("@/lib/db/backupFailure.js");
    const error = await live.archive.restoreBackupArchive([archiveBuf]).catch((e) => e);

    expect(failureKind(error)).toBe("diskFull");
    expect(createWriteStream).not.toHaveBeenCalled();
    expect(await connectionNames(live)).toEqual(["Live Untouched"]);
    expect(stagesIn(dataDir)).toEqual([]);
  });

  it("refuses a backup that fits only without its indexes before building them", async () => {
    const src = await bootWithConnection(makeTempDir("regent-bak-index-src-"), "Many rows");
    addUsageRows(src, 20_000);
    const archiveBuf = await downloadedArchive(src);
    const unpacked = await unpackedDbSize(archiveBuf);

    const dataDir = makeTempDir("regent-bak-index-dst-");
    const live = await bootWithConnection(dataDir, "Live Untouched");
    live.adapter.checkpoint();
    const liveDb = path.join(dataDir, "db", "data.sqlite");
    const roomWithoutIndexes = unpacked + fs.statSync(liveDb).size + 17 * 1024 * 1024;
    const exec = vi.spyOn(live.adapter, "exec");
    fakeDisk(dataDir, roomWithoutIndexes);

    await expect(live.archive.restoreBackupArchive([archiveBuf])).rejects.toMatchObject({
      kind: "diskFull",
    });
    expect(exec).not.toHaveBeenCalledWith(expect.stringContaining("INDEX"));
    expect(await connectionNames(live)).toEqual(["Live Untouched"]);
    expect(stagesIn(dataDir)).toEqual([]);

    fakeDisk(dataDir, roomWithoutIndexes + 3 * unpacked);
    await live.archive.restoreBackupArchive([archiveBuf]);
    expect(exec).toHaveBeenCalledWith(expect.stringContaining("INDEX"));
    expect(await connectionNames(live)).toEqual(["Many rows"]);
  });

  it("refuses a restore when the disk fills up between indexing and the safety copy", async () => {
    const dataDir = makeTempDir("regent-bak-filling-");
    const live = await bootWithConnection(dataDir, "Live Untouched");
    const archiveBuf = await downloadedArchive(live);
    const exec = vi.spyOn(live.adapter, "exec");
    const hasIndexed = () => exec.mock.calls.some(([sql]) => sql.includes("INDEX"));
    vi.spyOn(fs, "statfsSync").mockImplementation(() => ({
      bavail: hasIndexed() ? 0 : 1024 ** 3,
      bsize: 1,
    }));

    await expect(live.archive.restoreBackupArchive([archiveBuf])).rejects.toMatchObject({
      kind: "diskFull",
    });
    expect(hasIndexed()).toBe(true);
    expect(await connectionNames(live)).toEqual(["Live Untouched"]);
    expect(stagesIn(dataDir)).toEqual([]);
  });

  it("calls the disk full when it fills up during the backup an older database needs first", async () => {
    const dataDir = makeTempDir("regent-bak-older-");
    const live = await bootWithConnection(dataDir, "Live Untouched");
    live.adapter.exec("UPDATE _meta SET value = '4' WHERE key = 'schemaVersion'");
    const olderArchive = await downloadedArchive(live);
    live.adapter.exec("UPDATE _meta SET value = '6' WHERE key = 'schemaVersion'");
    const write = fs.writeFileSync;
    vi.spyOn(fs, "writeFileSync").mockImplementation((file, ...rest) => {
      if (String(file).includes("pinned-backups")) {
        throw Object.assign(new Error("write"), { code: "ENOSPC" });
      }
      return write(file, ...rest);
    });

    const { failureKind } = await import("@/lib/db/backupFailure.js");
    const error = await live.archive.restoreBackupArchive([olderArchive]).catch((e) => e);

    expect(error).toMatchObject({ name: "BackupRequired" });
    expect(failureKind(error)).toBe("diskFull");
    expect(await connectionNames(live)).toEqual(["Live Untouched"]);
  });

  it("puts the data and keys back when the restored database doesn't open", async () => {
    const dataDir = makeTempDir("regent-bak-undo-");
    const live = await bootWithConnection(dataDir, "Live Untouched");
    const keyBefore = fs.readFileSync(path.join(dataDir, "credentials.key"), "utf8");

    const unopenable = await buildUnopenableArchive(live);
    const failureOnOpening = "no such column: provider";
    await expect(live.archive.restoreBackupArchive([unopenable])).rejects.toThrow(failureOnOpening);

    const [connection] = await live.db.getProviderConnections();
    expect(connection).toMatchObject({
      name: "Live Untouched",
      apiKey: "sk-live-FAKE-untouched-01",
    });
    expect(fs.readFileSync(path.join(dataDir, "credentials.key"), "utf8")).toBe(keyBefore);
    expect(safetyCopiesIn(dataDir)).toEqual([]);
  });

  it.each([
    ["database", "data.sqlite"],
    ["key", "credentials.key"],
  ])(
    "keeps the whole safety copy and says where it is when the old %s can't be put back",
    async (_name, file) => {
      const dataDir = makeTempDir("regent-bak-stuck-");
      const live = await bootWithConnection(dataDir, "Live Untouched");
      const unopenable = await buildUnopenableArchive(live);
      const rename = fs.renameSync;
      let writes = 0;
      vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        const isPuttingBack = path.basename(to) === file && ++writes === 2;
        if (isPuttingBack) throw Object.assign(new Error(), { code: "EPERM" });
        rename(from, to);
      });

      const failure = await live.archive.restoreBackupArchive([unopenable]).catch((error) => error);

      const [copy] = safetyCopiesIn(dataDir);
      const copyDir = path.join(dataDir, "db", "backups", copy);
      expect(failure).toMatchObject({ kind: "notUndone" });
      expect(failure.message).toContain(copyDir);
      expect(fs.readdirSync(copyDir).sort()).toEqual(["credentials.key", "data.sqlite"]);
    },
  );

  it("refuses to make a backup without the credentials key it would need", async () => {
    const dataDir = makeTempDir("regent-bak-nokey-");
    const live = await bootWithConnection(dataDir, "Needs its key");
    fs.rmSync(path.join(dataDir, "credentials.key"));
    await expect(live.archive.createBackupArchive()).rejects.toMatchObject({ kind: "ownKey" });
  });

  it("reads back an entry too large for tar's octal size field", async () => {
    const size = 9 * 1024 ** 3;
    const header = await readAll(packTar([{ name: "data.sqlite", size, content: [] }]));
    const { value } = await readTar(Readable.from([header])).next();
    expect(value).toMatchObject({ name: "data.sqlite", size });
  });

  it("backs up an env-keyed instance and restores it into an empty file-keyed instance", async () => {
    const sourceDir = makeTempDir("regent-bak-env-src-");
    const targetDir = makeTempDir("regent-bak-env-dst-");
    const envKey = crypto.randomBytes(32).toString("base64");

    const src = await bootIn(sourceDir, { CREDENTIALS_KEY: envKey });
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Env Keyed",
      apiKey: "sk-live-FAKE-env-keyed-01",
    });
    expect(fs.existsSync(path.join(sourceDir, "credentials.key"))).toBe(false);

    const archiveBuf = await downloadedArchive(src);

    const dst = await bootIn(targetDir);
    await dst.archive.restoreBackupArchive([archiveBuf]);
    const conns = await dst.db.getProviderConnections();
    expect(conns).toHaveLength(1);
    expect(conns[0].apiKey).toBe("sk-live-FAKE-env-keyed-01");
  });

  it("preserves credentials.key.previous and refuses env-key mismatch on restore", async () => {
    const sourceDir = makeTempDir("regent-bak-prev-src-");
    const targetDir = makeTempDir("regent-bak-prev-dst-");
    const prevKey = crypto.randomBytes(32).toString("base64");

    const src = await bootIn(sourceDir);
    fs.writeFileSync(path.join(sourceDir, "credentials.key.previous"), `${prevKey}\n`, {
      mode: 0o600,
    });
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Rotated",
      apiKey: "sk-live-FAKE-rotated-01",
    });
    const archiveBuf = await downloadedArchive(src);

    const wrongEnvTarget = makeTempDir("regent-bak-wrong-env-");
    const envBoot = await bootIn(wrongEnvTarget, {
      CREDENTIALS_KEY: crypto.randomBytes(32).toString("base64"),
    });
    await expect(envBoot.archive.restoreBackupArchive([archiveBuf])).rejects.toMatchObject({
      kind: "otherKey",
    });

    const dst = await bootIn(targetDir);
    await dst.archive.restoreBackupArchive([archiveBuf]);
    expect(fs.readFileSync(path.join(targetDir, "credentials.key.previous"), "utf8")).toBe(
      `${prevKey}\n`,
    );
  });

  it("prefers CREDENTIALS_KEY over a stale credentials.key file and archives CREDENTIALS_KEY_PREVIOUS", async () => {
    const sourceDir = makeTempDir("regent-bak-env-prec-src-");
    const targetDir = makeTempDir("regent-bak-env-prec-dst-");
    const staleFileKey = crypto.randomBytes(32).toString("base64");
    const envKey = crypto.randomBytes(32).toString("base64");
    const envPrevKey = crypto.randomBytes(32).toString("base64");

    fs.writeFileSync(path.join(sourceDir, "credentials.key"), `${staleFileKey}\n`, { mode: 0o600 });
    const src = await bootIn(sourceDir, { CREDENTIALS_KEY: envKey });
    process.env.CREDENTIALS_KEY_PREVIOUS = envPrevKey;
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Env Wins",
      apiKey: "sk-live-FAKE-env-wins-01",
    });

    const archiveBuf = await downloadedArchive(src);

    const dst = await bootIn(targetDir);
    await dst.archive.restoreBackupArchive([archiveBuf]);
    const conns = await dst.db.getProviderConnections();
    expect(conns).toHaveLength(1);
    expect(conns[0].apiKey).toBe("sk-live-FAKE-env-wins-01");
    expect(fs.readFileSync(path.join(targetDir, "credentials.key.previous"), "utf8")).toContain(
      envPrevKey,
    );
  });

  it("does not write credentials.key or credentials.key.previous to disk when restoring into a CREDENTIALS_KEY env instance", async () => {
    const sourceDir = makeTempDir("regent-bak-nofile-src-");
    const targetDir = makeTempDir("regent-bak-nofile-dst-");
    const envKey = crypto.randomBytes(32).toString("base64");
    const prevKey = crypto.randomBytes(32).toString("base64");

    const src = await bootIn(sourceDir, { CREDENTIALS_KEY: envKey });
    process.env.CREDENTIALS_KEY_PREVIOUS = prevKey;
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Env Target",
      apiKey: "sk-live-FAKE-env-target-01",
    });
    const archiveBuf = await downloadedArchive(src);

    const dst = await bootIn(targetDir, { CREDENTIALS_KEY: envKey });
    await dst.archive.restoreBackupArchive([archiveBuf]);
    expect(fs.existsSync(path.join(targetDir, "credentials.key"))).toBe(false);
    expect(fs.existsSync(path.join(targetDir, "credentials.key.previous"))).toBe(false);
    const conns = await dst.db.getProviderConnections();
    expect(conns).toHaveLength(1);
    expect(conns[0].apiKey).toBe("sk-live-FAKE-env-target-01");
  });

  it("validates against the restored keyring rather than a live credentials.key.previous that restore deletes", async () => {
    const sourceDir = makeTempDir("regent-bak-liveprev-src-");
    const targetDir = makeTempDir("regent-bak-liveprev-dst-");
    const keyA = crypto.randomBytes(32).toString("base64");
    const keyB = crypto.randomBytes(32).toString("base64");

    const src = await bootIn(sourceDir, { CREDENTIALS_KEY: keyA });
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "Needs A",
      apiKey: "sk-live-FAKE-needs-a-01",
    });
    src.adapter.checkpoint();
    const srcDbBytes = fs.readFileSync(path.join(sourceDir, "db", "data.sqlite"));
    const archiveWithoutPrev = await buildSignedArchive({
      "data.sqlite": srcDbBytes,
      "credentials.key": `${keyB}\n`,
    });

    const dst = await bootIn(targetDir);
    fs.writeFileSync(path.join(targetDir, "credentials.key.previous"), `${keyA}\n`, {
      mode: 0o600,
    });
    await expect(dst.archive.restoreBackupArchive([archiveWithoutPrev])).rejects.toMatchObject({
      kind: "otherKey",
    });
  });

  it("creates and restores a backup archive using the sql.js adapter", async () => {
    const sourceDir = makeTempDir("regent-bak-sqljs-src-");
    const targetDir = makeTempDir("regent-bak-sqljs-dst-");

    async function bootSqlJs(dir) {
      closeActiveDb();
      process.env.DATA_DIR = dir;
      delete process.env.CREDENTIALS_KEY;
      delete process.env.CREDENTIALS_KEY_PREVIOUS;
      vi.resetModules();
      const { createSqlJsAdapter } = await import("@/lib/db/adapters/sqljsAdapter.js");
      const { ensureDirs, DATA_FILE } = await import("@/lib/db/paths.js");
      const { runMigrationOnce } = await import("@/lib/db/migrate.js");
      ensureDirs();
      const adapter = await createSqlJsAdapter(DATA_FILE);
      await runMigrationOnce(adapter);
      if (global._dbAdapter) {
        global._dbAdapter.instance = adapter;
        global._dbAdapter.initPromise = Promise.resolve(adapter);
        global._dbAdapter.logged = true;
      } else {
        global._dbAdapter = {
          instance: adapter,
          initPromise: Promise.resolve(adapter),
          logged: true,
        };
      }
      const db = await import("@/lib/db/index.js");
      const archive = await import("@/lib/db/archive.js");
      return { adapter, db, archive };
    }

    const src = await bootSqlJs(sourceDir);
    await src.db.createProviderConnection({
      provider: "openai",
      authType: "apikey",
      name: "SqlJs Conn",
      apiKey: "sk-live-FAKE-sqljs-01",
    });
    const archiveBuf = await downloadedArchive(src);

    const dst = await bootSqlJs(targetDir);
    const res = await dst.archive.restoreBackupArchive([archiveBuf]);
    expect(res).toEqual({ restored: true });

    const reopened = await bootIn(targetDir);
    const conns = await reopened.db.getProviderConnections();
    expect(conns).toHaveLength(1);
    expect(conns[0].apiKey).toBe("sk-live-FAKE-sqljs-01");
  });
});
