import { EventEmitter } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const db = vi.hoisted(() => ({ getUsageStats: vi.fn() }));
vi.mock("@/lib/db/index.js", () => ({
  getUsageStats: db.getUsageStats,
  statsEmitter: new EventEmitter().setMaxListeners(50),
  getActiveRequests: async () => ({}),
  getActiveProviders: () => [],
}));

const usage = await import("@/app/api/usage/stream/route.js");
const providers = await import("@/app/api/providers/stream/route.js");
const consoleLog = await import("@/app/api/translator/console-logs/stream/route.js");
const { clearConsoleLogs, getConsoleEmitter } = await import("@/lib/consoleLogBuffer.js");

let clients;

async function connect(route) {
  const browser = new AbortController();
  const response = await route.GET(
    new Request("http://localhost/stream", { signal: browser.signal }),
  );
  const client = { response, leave: () => browser.abort() };
  clients.push(client);
  return client;
}

async function openAll(route) {
  const opened = [];
  for (let place = 0; place < 16; place++) opened.push(await connect(route));
  expect(opened.map(({ response }) => response.status)).toEqual(Array(16).fill(200));
  return opened;
}

const statusOfNext = async (route) => (await connect(route)).response.status;

const ENDINGS = [
  ["the browser leaves", async (client) => client.leave()],
  ["the stream is cancelled", async (client) => client.response.body.cancel()],
  [
    "the browser leaves and the stream is cancelled",
    async (client) => {
      client.leave();
      await client.response.body.cancel();
    },
  ],
];

beforeEach(() => {
  clients = [];
  db.getUsageStats.mockReset().mockResolvedValue({ totalRequests: 1 });
});

afterEach(() => clients.forEach((client) => client.leave()));

describe("the limit on open Usage streams", () => {
  it("refuses the 17th without calculating usage, and leaves Providers its own places", async () => {
    await openAll(usage);
    db.getUsageStats.mockClear();

    expect(await statusOfNext(usage)).toBe(429);
    expect(db.getUsageStats).not.toHaveBeenCalled();

    await openAll(providers);
    expect(await statusOfNext(providers)).toBe(429);
  });

  it.each(ENDINGS)("frees one place when %s during the first calculation", async (_, end) => {
    let finishCalculation;
    db.getUsageStats.mockReturnValue(
      new Promise((resolve) => {
        finishCalculation = resolve;
      }),
    );
    const [first] = await openAll(usage);

    await end(first);
    finishCalculation({ totalRequests: 1 });

    expect(await statusOfNext(usage)).toBe(200);
    expect(await statusOfNext(usage)).toBe(429);
  });

  it("frees one place when the calculation fails, also once the browser leaves after it", async () => {
    db.getUsageStats.mockRejectedValueOnce(new Error("database is locked"));
    const [failed] = await openAll(usage);
    await expect(failed.response.text()).rejects.toThrow("database is locked");
    failed.leave();

    expect(await statusOfNext(usage)).toBe(200);
    expect(await statusOfNext(usage)).toBe(429);
  });

  it("keeps no place for a browser that left before its stream opened", async () => {
    for (let visit = 0; visit < 17; visit++)
      await usage.GET(new Request("http://localhost/stream", { signal: AbortSignal.abort() }));

    expect(await statusOfNext(usage)).toBe(200);
  });
});

describe("the limit on open Console Log streams", () => {
  it("refuses the 17th, and leaves Usage and Providers their own places", async () => {
    await openAll(consoleLog);
    expect(await statusOfNext(consoleLog)).toBe(429);

    await openAll(usage);
    await openAll(providers);
  });

  it.each(ENDINGS)("frees one place when %s", async (_, end) => {
    const [first] = await openAll(consoleLog);

    await end(first);

    expect(await statusOfNext(consoleLog)).toBe(200);
    expect(await statusOfNext(consoleLog)).toBe(429);
  });

  it("keeps no place and no listener for a browser that left before its stream opened", async () => {
    const listeners = () => getConsoleEmitter().listenerCount("lines");
    const before = listeners();
    for (let visit = 0; visit < 17; visit++)
      await consoleLog.GET(new Request("http://localhost/stream", { signal: AbortSignal.abort() }));

    expect(listeners()).toBe(before);
    expect(await statusOfNext(consoleLog)).toBe(200);
  });

  it("tells a browser that connects after a clear that the log is empty", async () => {
    clearConsoleLogs();
    const { response } = await connect(consoleLog);
    const { value } = await response.body.getReader().read();
    expect(new TextDecoder().decode(value)).toBe('data: {"type":"init","logs":[]}\n\n');
  });
});
