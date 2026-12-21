import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { vi } from "vite-plus/test";

export function createTempDataDir(prefix) {
  const originalDataDir = process.env.DATA_DIR;
  const tempDir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  process.env.DATA_DIR = tempDir;
  return {
    tempDir,
    restore() {
      fs.rmSync(tempDir, { recursive: true, force: true });
      if (originalDataDir === undefined) delete process.env.DATA_DIR;
      else process.env.DATA_DIR = originalDataDir;
    },
  };
}

export async function openIsolatedDb(prefix) {
  const dir = createTempDataDir(prefix);
  const fetchBeforeOpen = globalThis.fetch;
  try {
    global._dbAdapter?.instance?.close?.();
  } catch {}
  delete global._dbAdapter;
  vi.resetModules();
  const db = await import("@/lib/db/index.js");
  await db.initDb();
  const { getAdapter, resetAdapter } = await import("@/lib/db/driver.js");
  const adapter = await getAdapter();
  return {
    db,
    adapter,
    tempDir: dir.tempDir,
    close() {
      resetAdapter();
      vi.resetModules();
      globalThis.fetch = fetchBeforeOpen;
      dir.restore();
    },
  };
}

const drainUnawaitedSyncSqliteFlush = () => new Promise((resolve) => setImmediate(resolve));

export async function saveAndFlushRequestDetailAssumingSyncSqlite(db, detail) {
  await import("open-sse/providers/pricing.js");
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  try {
    await db.saveRequestDetail(detail);
    await vi.advanceTimersByTimeAsync(5000);
    await drainUnawaitedSyncSqliteFlush();
  } finally {
    vi.useRealTimers();
  }
}
