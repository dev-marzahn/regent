import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { openIsolatedDb } from "./helpers/libSharedDb.js";

const SHUTDOWN_EVENTS = ["beforeExit", "SIGINT", "SIGTERM", "exit"];
const listenerCounts = () => SHUTDOWN_EVENTS.map((event) => process.listenerCount(event));

let testRunnerListeners;
let isolated;
let exit;

async function loadRepoCopy() {
  vi.resetModules();
  return import("@/lib/db/repos/requestDetailsRepo.js");
}

function savedIds() {
  const file = new DatabaseSync(path.join(isolated.tempDir, "db", "data.sqlite"));
  const rows = file.prepare("SELECT id FROM requestDetails ORDER BY id").all();
  file.close();
  return rows.map((row) => row.id);
}

beforeEach(async () => {
  testRunnerListeners = SHUTDOWN_EVENTS.map((event) => [event, process.rawListeners(event)]);
  for (const event of SHUTDOWN_EVENTS) process.removeAllListeners(event);
  exit = vi.spyOn(process, "exit").mockImplementation(() => {});
  isolated = await openIsolatedDb("regent-shutdown-");
  await isolated.db.updateSettings({ enableObservability: true });
});

afterEach(() => {
  isolated.close();
  exit.mockRestore();
  for (const [event, listeners] of testRunnerListeners) {
    process.removeAllListeners(event);
    for (const listener of listeners) process.on(event, listener);
  }
});

describe("request details waiting in memory at shutdown", () => {
  it.each([
    ["SIGINT", [[0]]],
    ["SIGTERM", [[0]]],
    ["beforeExit", []],
    ["exit", []],
  ])("%s writes the rows of every loaded copy", async (event, exitCalls) => {
    const first = await loadRepoCopy();
    const second = await loadRepoCopy();
    await first.saveRequestDetail({ id: "copy-1", model: "demo" });
    await second.saveRequestDetail({ id: "copy-2", model: "demo" });

    process.emit(event);

    expect(savedIds()).toEqual(["copy-1", "copy-2"]);
    expect(exit.mock.calls).toEqual(exitCalls);
  });

  it("writes rows whose flush has started but not finished", async () => {
    const repo = await loadRepoCopy();
    await repo.saveRequestDetail({ id: "in-flight", model: "demo" });
    const flushing = repo.flushRequestDetails();

    process.emit("exit");

    expect(savedIds()).toEqual(["in-flight"]);
    await flushing;
  });

  it("still ends the process when the write fails", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const repo = await loadRepoCopy();
    await repo.saveRequestDetail({ id: "unwritable", model: "demo", response: { size: 1n } });

    expect(() => process.emit("SIGTERM")).not.toThrow();

    expect(exit.mock.calls).toEqual([[0]]);
    expect(savedIds()).toEqual([]);
    expect(logged).toHaveBeenCalledOnce();
    logged.mockRestore();
  });

  it("leaves no listener once the rows are written, and guards the next row again", async () => {
    const idle = listenerCounts();
    const repo = await loadRepoCopy();

    await repo.saveRequestDetail({ id: "row-1", model: "demo" });
    expect(listenerCounts()).toEqual(idle.map((count) => count + 1));
    await repo.flushRequestDetails();
    expect(listenerCounts()).toEqual(idle);

    await repo.saveRequestDetail({ id: "row-2", model: "demo" });
    process.emit("exit");
    expect(savedIds()).toEqual(["row-1", "row-2"]);
    expect(listenerCounts()).toEqual(idle);
  });
});
