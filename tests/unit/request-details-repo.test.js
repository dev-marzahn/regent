import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import { describe, it, expect, beforeAll, afterAll, vi } from "vite-plus/test";
import { getInputTokens } from "@/app/(dashboard)/dashboard/usage/components/tokenDisplay.js";
import { saveAndFlushRequestDetail } from "./helpers/libSharedDb.js";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;
let adapter;

async function saveDetail(detail) {
  await saveAndFlushRequestDetail(detail);
  expect(await db.getRequestDetailById(detail.id)).not.toBeNull();
}

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-details-tab-"));
  process.env.DATA_DIR = tempDir;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  await db.updateSettings({ enableObservability: true, observabilityBatchSize: 1 });

  const { getAdapter } = await import("@/lib/db/driver.js");
  adapter = await getAdapter();
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

describe("request details repo edge cases", () => {
  it("falls back to {} on corrupt data JSON without throwing", async () => {
    adapter.run(
      `INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES(?, ?, ?, ?, ?, ?, ?)`,
      ["corrupt-1", new Date().toISOString(), "openai", "gpt-4", null, "ok", "{not-valid-json"],
    );

    const res = await db.getRequestDetails({ provider: "openai" });
    expect(Array.isArray(res.details)).toBe(true);
    const corrupt = res.details.find((d) => Object.keys(d).length === 0);
    expect(corrupt).toEqual({});
  });

  it("returns empty details with valid meta for pages beyond the end", async () => {
    const res = await db.getRequestDetails({ page: 9999, pageSize: 20 });
    expect(res.details).toEqual([]);
    expect(res.pagination.page).toBe(9999);
    expect(res.pagination.hasNext).toBe(false);
    expect(res.pagination.totalItems).toBeGreaterThanOrEqual(0);
  });

  it("throws on invalid startDate and accepts valid date filter ranges", async () => {
    await expect(db.getRequestDetails({ startDate: "not-a-date" })).rejects.toThrow();
    const res = await db.getRequestDetails({
      startDate: "2020-01-01T00:00:00",
      endDate: "2999-01-01T00:00:00",
    });
    expect(Array.isArray(res.details)).toBe(true);
  });

  it("returns rows for large pageSize and truncates oversized fields safely", async () => {
    await saveDetail({
      id: "big-1",
      provider: "anthropic",
      model: "claude-3",
      status: "ok",
      tokens: { input_tokens: 5 },
      request: { method: "POST" },
      response: { content: "hi" },
    });
    const res = await db.getRequestDetails({ pageSize: 9999 });
    expect(res.details.length).toBeGreaterThanOrEqual(1);
    expect(res.pagination.pageSize).toBe(9999);

    const huge = "x".repeat(200 * 1024);
    await saveDetail({
      id: "trunc-1",
      provider: "openai",
      model: "gpt-4",
      status: "ok",
      tokens: {},
      request: { blob: huge },
      response: { content: "ok" },
    });
    const got = await db.getRequestDetailById("trunc-1");
    expect(got).toBeDefined();
    expect(() => JSON.stringify(got)).not.toThrow();
    expect(got.request._truncated).toBe(true);
  });

  it("keeps the error of a failed reply too long to store", async () => {
    await saveDetail({
      id: "trunc-error",
      status: "error",
      response: { error: "Overloaded", status: 503, content: "x".repeat(200 * 1024) },
    });
    const { response } = await db.getRequestDetailById("trunc-error");
    expect(response).toMatchObject({ _truncated: true, error: "Overloaded", status: 503 });
  });

  it("handles sparse rows without tokens cleanly through getInputTokens", async () => {
    adapter.run(
      `INSERT INTO requestDetails(id, timestamp, provider, model, connectionId, status, data) VALUES(?, ?, ?, ?, ?, ?, ?)`,
      [
        "sparse-1",
        new Date().toISOString(),
        "openai",
        null,
        null,
        null,
        JSON.stringify({ id: "sparse-1" }),
      ],
    );
    const got = await db.getRequestDetailById("sparse-1");
    expect(got.tokens).toBeUndefined();
    expect(getInputTokens(got.tokens)).toBe(0);
  });
});

describe("backupDbLite", () => {
  it("omits requestDetails while preserving settings", async () => {
    const { backupDbLite } = await import("@/lib/db/backup.js");
    await saveDetail({
      id: "bk-1",
      provider: "openai",
      model: "m",
      status: "ok",
      tokens: {},
      request: {},
      response: {},
    });

    const backupDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-bklite-"));
    const dest = backupDbLite(adapter, backupDir);
    expect(fs.existsSync(dest)).toBe(true);

    const Database = (await import("better-sqlite3")).default;
    const bak = new Database(dest);
    try {
      const rdTable = bak
        .prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='requestDetails'")
        .get();
      expect(rdTable).toBeUndefined();
      const st = bak.prepare("SELECT COUNT(*) c FROM settings").get();
      expect(st.c).toBeGreaterThanOrEqual(1);
    } finally {
      bak.close();
      fs.rmSync(backupDir, { recursive: true, force: true });
    }
  });
});

describe("getDistinctProviders", () => {
  it("returns sorted, deduplicated non-null providers", async () => {
    await saveDetail({
      id: "dp-1",
      provider: "openai",
      model: "m",
      status: "ok",
      tokens: {},
      request: {},
      response: {},
    });
    await saveDetail({
      id: "dp-2",
      provider: "anthropic",
      model: "m",
      status: "ok",
      tokens: {},
      request: {},
      response: {},
    });
    await saveDetail({
      id: "dp-3",
      provider: "openai",
      model: "m",
      status: "ok",
      tokens: {},
      request: {},
      response: {},
    });

    const list = await db.getDistinctProviders();
    expect(list).toContain("openai");
    expect(list).toContain("anthropic");
    expect(new Set(list).size).toBe(list.length);
    expect(list.every((p) => p !== null)).toBe(true);
    expect(list).toEqual([...list].sort());
  });
});

describe("GET /api/usage/request-details validation", () => {
  let GET;
  beforeAll(async () => {
    ({ GET } = await import("@/app/api/usage/request-details/route.js"));
  });

  const makeReq = (query) => new Request(`http://localhost/api/usage/request-details?${query}`);

  it("rejects out-of-bounds page and pageSize with 400", async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: -100, max: 0 }), async (badPage) => {
        expect((await GET(makeReq(`page=${badPage}`))).status).toBe(400);
      }),
      { numRuns: 15 },
    );
    await fc.assert(
      fc.asyncProperty(
        fc.oneof(fc.integer({ min: -100, max: 0 }), fc.integer({ min: 101, max: 1000 })),
        async (badSize) => {
          expect((await GET(makeReq(`pageSize=${badSize}`))).status).toBe(400);
        },
      ),
      { numRuns: 15 },
    );
  });

  it("defaults non-numeric pageSize to 20, catches invalid startDate as 500, and returns 200 on valid queries", async () => {
    const nanRes = await GET(makeReq("pageSize=abc"));
    expect(nanRes.status).toBe(200);
    expect((await nanRes.json()).pagination.pageSize).toBe(20);

    const badDate = await GET(makeReq("startDate=not-a-date"));
    expect(badDate.status).toBe(500);
    expect((await badDate.json()).error).toBeDefined();

    const ok = await GET(makeReq("page=1&pageSize=20"));
    expect(ok.status).toBe(200);
    const body = await ok.json();
    expect(Array.isArray(body.details)).toBe(true);
    expect(body.pagination).toMatchObject({ page: 1, pageSize: 20 });
  });
});
