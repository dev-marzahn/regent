import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let db;
let nodes;
let node;
let providers;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-startup-wait-"));
  process.env.DATA_DIR = tempDir;
  delete global._dbAdapter;
  vi.resetModules();
  db = await import("@/lib/db/index.js");
  nodes = await import("@/app/api/provider-nodes/route.js");
  node = await import("@/app/api/provider-nodes/[id]/route.js");
  providers = await import("@/app/api/providers/route.js");
});

afterAll(() => {
  global._dbAdapter?.instance?.close?.();
  delete global._dbAdapter;
  fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

const request = (method, body) =>
  new Request("http://localhost/api", { method, body: JSON.stringify(body) });

const DETAILS = { name: "Box", prefix: "box", apiType: "chat", baseUrl: "https://box.example/v1" };

const create = (type, fields) => nodes.POST(request("POST", { ...DETAILS, type, ...fields }));
const created = async (type, fields) => (await (await create(type, fields)).json()).node;
const update = (id, fields) =>
  node.PUT(request("PUT", { ...DETAILS, ...fields }), { params: Promise.resolve({ id }) });
const addKey = (provider, name) =>
  providers.POST(request("POST", { provider, name, apiKey: `sk-FAKE-${name}` }));
const keyWaits = async (provider) =>
  (await db.getProviderConnections({ provider })).map(
    (key) => key.providerSpecificData.startupWaitSeconds,
  );
const storedWait = async (id) => (await db.getProviderNodeById(id)).startupWaitSeconds;

describe.each(["openai-compatible", "anthropic-compatible"])("the startup wait of %s", (type) => {
  it("reaches the keys an endpoint has and the ones added later, until it is off", async () => {
    const { id } = await created(type, { startupWaitSeconds: 120 });
    await addKey(id, "first");
    expect(await keyWaits(id)).toEqual([120]);

    expect((await update(id, { startupWaitSeconds: 300 })).status).toBe(200);
    await addKey(id, "second");
    expect(await keyWaits(id)).toEqual([300, 300]);

    await update(id, { name: "Renamed" });
    expect(await storedWait(id)).toBe(300);
    expect(await keyWaits(id)).toEqual([300, 300]);

    await update(id, { startupWaitSeconds: 0 });
    expect(await storedWait(id)).toBe(0);
    expect(await keyWaits(id)).toEqual([0, 0]);
  });

  it("is refused unless it is a whole number from 0 to 600", async () => {
    const { id } = await created(type, { startupWaitSeconds: 600 });
    for (const startupWaitSeconds of [-1, 601, 1.5, "60", null, true]) {
      for (const reply of [
        await create(type, { startupWaitSeconds }),
        await update(id, { startupWaitSeconds }),
      ]) {
        expect(reply.status).toBe(400);
        expect((await reply.json()).error).toMatch(/whole number from 0 to 600/);
      }
    }
    expect(await storedWait(id)).toBe(600);
  });

  it("isn't added to an endpoint that has none by another edit", async () => {
    const existing = await created(type);
    await addKey(existing.id, "only");
    await update(existing.id, { name: "Renamed" });

    expect(await db.getProviderNodeById(existing.id)).not.toHaveProperty("startupWaitSeconds");
    const [key] = await db.getProviderConnections({ provider: existing.id });
    expect(key.providerSpecificData).not.toHaveProperty("startupWaitSeconds");
  });
});

it("editing an endpoint keeps what was set on one key and never on the endpoint", async () => {
  const { id } = await created("openai-compatible");
  await addKey(id, "only");
  const [key] = await db.getProviderConnections({ provider: id });
  const ownSettings = { streamUsage: false, startupWaitSeconds: 90 };
  await db.updateProviderConnection(key.id, {
    providerSpecificData: { ...key.providerSpecificData, ...ownSettings },
  });

  await update(id, { name: "Renamed" });

  const { providerSpecificData } = await db.getProviderConnectionById(key.id);
  expect(providerSpecificData).toMatchObject({ ...ownSettings, nodeName: "Renamed" });
});

it("a custom embedding provider refuses a startup wait", async () => {
  const { id } = await created("custom-embedding");
  expect((await create("custom-embedding", { startupWaitSeconds: 60 })).status).toBe(400);
  expect((await update(id, { startupWaitSeconds: 60 })).status).toBe(400);
  expect(await storedWait(id)).toBeUndefined();
});
