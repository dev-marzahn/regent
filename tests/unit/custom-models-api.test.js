import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

let tempDir;
const originalDataDir = process.env.DATA_DIR;
let GET;
let POST;
let PATCH;
let DELETE;

const req = (body, method = "POST") =>
  new Request("http://localhost/api/models/custom", { method, body: JSON.stringify(body) });

async function savedModels() {
  const res = await GET();
  expect(res.status).toBe(200);
  return (await res.json()).models;
}

async function clearModels() {
  for (const model of await savedModels()) {
    const url = new URL("http://localhost/api/models/custom");
    url.searchParams.set("providerAlias", model.providerAlias);
    url.searchParams.set("id", model.id);
    url.searchParams.set("type", model.type || "llm");
    const res = await DELETE(new Request(url, { method: "DELETE" }));
    expect(res.status).toBe(200);
  }
}

describe("/api/models/custom", () => {
  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-custom-models-"));
    process.env.DATA_DIR = tempDir;
    delete global._dbAdapter;
    vi.resetModules();
    ({ GET, POST, PATCH, DELETE } = await import("../../src/app/api/models/custom/route.js"));
  });

  afterAll(() => {
    global._dbAdapter?.instance?.close?.();
    delete global._dbAdapter;
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  beforeEach(async () => {
    await clearModels();
  });

  it("strips a pasted provider prefix when saving custom models", async () => {
    const aliasArb = fc.stringMatching(/^[a-z]{2,8}$/);
    const rawIdArb = fc.stringMatching(/^[a-z0-9._-]{1,20}$/);

    await fc.assert(
      fc.asyncProperty(aliasArb, rawIdArb, async (providerAlias, bareId) => {
        await clearModels();
        const res = await POST(
          req({ providerAlias, id: ` ${providerAlias}/${bareId} `, name: "Display Name" }),
        );
        expect(res.status).toBe(200);
        const models = await savedModels();
        expect(models).toEqual([
          expect.objectContaining({ providerAlias, id: bareId, name: "Display Name" }),
        ]);
      }),
      { numRuns: 25 },
    );
  });

  it.each([
    ["trims padded names", "padded", "  My Model  ", "My Model"],
    ["caps names at 120 chars", "long", "a".repeat(121), "a".repeat(120)],
    ["falls back to id when name is empty", "empty", "   ", "empty"],
  ])("%s", async (_label, id, name, expectedName) => {
    const res = await POST(req({ providerAlias: "kr", id, name }));
    expect(res.status).toBe(200);
    expect(await savedModels()).toEqual([
      expect.objectContaining({ providerAlias: "kr", id, name: expectedName }),
    ]);
  });

  it("rejects an id that is only the prefix", async () => {
    const res = await POST(req({ providerAlias: "kr", id: "kr/" }));
    expect(res.status).toBe(400);
    expect(await savedModels()).toEqual([]);
  });

  it("PATCH updates a valid name and preserves the stored name when non-string", async () => {
    await POST(req({ providerAlias: "kr", id: "m", name: "Initial" }));

    const res1 = await PATCH(req({ providerAlias: "kr", id: "m", name: "  Nice  " }, "PATCH"));
    expect(res1.status).toBe(200);
    expect((await savedModels())[0].name).toBe("Nice");

    const res2 = await PATCH(req({ providerAlias: "kr", id: "m", name: 42 }, "PATCH"));
    expect(res2.status).toBe(200);
    expect((await savedModels())[0].name).toBe("Nice");
  });
});
