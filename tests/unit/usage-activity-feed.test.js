import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";

let tempDir;
const originalDataDir = process.env.DATA_DIR;
let db;
let route;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-activity-feed-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  await db.initDb();
  route = await import("../../src/app/api/usage/stream/route.js");
});

afterEach(() => {
  vi.useRealTimers();
});

afterAll(() => {
  try { global._dbAdapter?.instance?.close?.(); } catch {}
  delete global._dbAdapter;
  fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

function collectEvents(emitter, name) {
  const seen = [];
  const listener = () => seen.push(name);
  emitter.on(name, listener);
  return { seen, stop: () => emitter.off(name, listener) };
}

async function readUntil(reader, predicate) {
  const decoder = new TextDecoder();
  let text = "";
  for (let i = 0; i < 20; i++) {
    const { done, value } = await reader.read();
    if (done) break;
    text += decoder.decode(value);
    if (predicate(text)) break;
  }
  return text;
}

describe("active provider tracking", () => {
  it("lists a provider while one of its requests is pending and drops it when the request finishes", () => {
    expect(db.getActiveProviders()).toEqual([]);

    const first = db.trackPendingRequest("m", "openai", "conn-a", true);
    const second = db.trackPendingRequest("m", "openai", "conn-b", true);
    const other = db.trackPendingRequest("m", "claude", "conn-c", true);
    expect(db.getActiveProviders().sort()).toEqual(["claude", "openai"]);

    first.finish();
    expect(db.getActiveProviders().sort()).toEqual(["claude", "openai"]);
    second.finish();
    expect(db.getActiveProviders()).toEqual(["claude"]);
    other.finish();
    expect(db.getActiveProviders()).toEqual([]);
  });

  it("emits activity when a provider becomes busy and when it goes idle, not for each extra request", () => {
    const activity = collectEvents(db.statsEmitter, "activity");

    const first = db.trackPendingRequest("m", "openai", "conn-a", true);
    const second = db.trackPendingRequest("m", "openai", "conn-a", true);
    expect(activity.seen).toHaveLength(1);

    first.finish();
    expect(activity.seen).toHaveLength(1);
    second.finish();
    expect(activity.seen).toHaveLength(2);
    activity.stop();
  });

  it("finishes an idle request after fifteen minutes but keeps one that keeps receiving chunks", () => {
    vi.useFakeTimers();
    const silent = db.trackPendingRequest("m", "silent-provider", "conn-s", true);
    const streaming = db.trackPendingRequest("m", "streaming-provider", "conn-t", true);

    for (let minute = 0; minute < 20; minute++) {
      vi.advanceTimersByTime(60 * 1000);
      streaming.touch();
    }

    expect(db.getActiveProviders()).toEqual(["streaming-provider"]);
    streaming.finish();
    silent.finish();
  });
});

describe("usage stream route activity events", () => {
  it("sends the active providers on connect and again whenever activity changes", async () => {
    const pending = db.trackPendingRequest("m", "openai", "conn-a", true);
    const response = await route.GET(new Request("http://localhost/api/usage/stream"));
    const reader = response.body.getReader();

    const initial = await readUntil(reader, (text) => text.includes("event: activity"));
    expect(initial).toContain(`event: activity\ndata: ${JSON.stringify(["openai"])}\n\n`);

    const next = db.trackPendingRequest("m", "claude", "conn-c", true);
    const afterBusy = await readUntil(reader, (text) => text.includes(JSON.stringify(["openai", "claude"])));
    expect(afterBusy).toContain(`event: activity\ndata: ${JSON.stringify(["openai", "claude"])}\n\n`);

    next.finish();
    pending.finish();
    const afterIdle = await readUntil(reader, (text) => text.includes("event: activity\ndata: []"));
    expect(afterIdle).toContain("event: activity\ndata: []\n\n");

    await reader.cancel();
  });

  it("stops listening for activity once the client disconnects", async () => {
    const before = db.statsEmitter.listenerCount("activity");
    const response = await route.GET(new Request("http://localhost/api/usage/stream"));
    const reader = response.body.getReader();
    await readUntil(reader, (text) => text.includes("event: activity"));
    expect(db.statsEmitter.listenerCount("activity")).toBe(before + 1);

    await reader.cancel();

    expect(db.statsEmitter.listenerCount("activity")).toBe(before);
  });
});
