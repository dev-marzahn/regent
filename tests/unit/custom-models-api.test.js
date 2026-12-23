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
let disabledRoute;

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

async function disabledIds(providerAlias) {
  const url = `http://localhost/api/models/disabled?providerAlias=${providerAlias}`;
  return (await (await disabledRoute.GET(new Request(url))).json()).ids;
}

function storeRow(scope, key, value) {
  global._dbAdapter.instance.run("INSERT OR REPLACE INTO kv(scope, key, value) VALUES(?, ?, ?)", [
    scope,
    key,
    JSON.stringify(value),
  ]);
}

describe("/api/models/custom", () => {
  beforeAll(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-custom-models-"));
    process.env.DATA_DIR = tempDir;
    delete global._dbAdapter;
    vi.resetModules();
    ({ GET, POST, PATCH, DELETE } = await import("@/app/api/models/custom/route.js"));
    disabledRoute = await import("@/app/api/models/disabled/route.js");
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

  it("adding a stored model again without a name answers and keeps the stored record", async () => {
    const stored = { providerAlias: "el", id: "eleven_v4", type: "tts", name: "My voice" };
    storeRow("customModels", "el|eleven_v4|tts", stored);

    const res = await POST(req({ providerAlias: "el", id: "eleven_v4", type: "tts", name: "" }));

    expect(await res.json()).toEqual({ success: true, added: false, model: stored });
    expect(await savedModels()).toEqual([stored]);
  });

  it("adding a stored nameless model again without a name names it after its id", async () => {
    const nameless = { providerAlias: "el", id: "eleven_v4", type: "tts" };
    storeRow("customModels", "el|eleven_v4|tts", nameless);

    const res = await POST(req({ ...nameless, name: "" }));

    const named = { ...nameless, name: "eleven_v4" };
    expect(await res.json()).toEqual({ success: true, added: false, model: named });
    expect(await savedModels()).toEqual([named]);
  });

  describe("removing an id stored under a provider's alias and its id", () => {
    const remove = (providerAlias, type) => {
      const params = new URLSearchParams({ providerAlias, id: "x", type });
      return DELETE(new Request(`http://localhost/api/models/custom?${params}`));
    };
    const store = async (type, aliases) => {
      for (const providerAlias of aliases) await POST(req({ providerAlias, id: "x", type }));
    };

    it.each([
      ["el", "elevenlabs"],
      ["fish", "fish-audio"],
      ["mimo", "xiaomi-mimo"],
    ])("removes the speech model under %s and %s, whichever is named", async (alias, id) => {
      for (const named of [alias, id]) {
        await store("tts", [alias, id, "openai"]);
        await store("stt", [alias]);
        expect((await remove(named, "tts")).status).toBe(200);
        const left = (await savedModels()).map((m) => `${m.providerAlias}/${m.type}`);
        expect(left.sort()).toEqual([`${alias}/stt`, "openai/tts"].sort());
      }
    });

    it("removes only the named record of another kind", async () => {
      await store("stt", ["el", "elevenlabs"]);
      await remove("el", "stt");
      expect((await savedModels()).map((m) => m.providerAlias)).toEqual(["elevenlabs"]);
    });
  });

  describe("with a disabled list", () => {
    beforeEach(() => storeRow("disabledModels", "el", ["a", "b", "c"]));

    it("adding a disabled speech model restores only that id", async () => {
      const res = await POST(req({ providerAlias: "el", id: "b", type: "tts" }));

      expect(await res.json()).toEqual({
        success: true,
        added: true,
        model: { providerAlias: "el", id: "b", type: "tts", name: "b" },
      });
      expect(await disabledIds("el")).toEqual(["a", "c"]);
    });

    it("adding a speech model under the provider's id restores it too", async () => {
      await POST(req({ providerAlias: "elevenlabs", id: "b", type: "tts" }));
      expect(await disabledIds("el")).toEqual(["a", "c"]);
    });

    it.each(["llm", "stt", undefined])("adding a %s model leaves the list alone", async (type) => {
      expect((await POST(req({ providerAlias: "el", id: "b", type }))).status).toBe(200);
      expect(await disabledIds("el")).toEqual(["a", "b", "c"]);
    });

    it.each([
      ["model", "customModels", "INSERT"],
      ["restore", "disabledModels", "UPDATE"],
    ])("stores neither when the %s write fails", async (_label, scope, operation) => {
      const { raw } = global._dbAdapter.instance;
      raw.exec(
        `CREATE TRIGGER refuse_write BEFORE ${operation} ON kv WHEN NEW.scope = '${scope}' BEGIN SELECT RAISE(ABORT, 'refused'); END`,
      );
      try {
        const res = await POST(req({ providerAlias: "el", id: "b", type: "tts" }));
        expect(res.status).toBe(500);
      } finally {
        raw.exec("DROP TRIGGER refuse_write");
      }
      expect(await savedModels()).toEqual([]);
      expect(await disabledIds("el")).toEqual(["a", "b", "c"]);
    });

    it.each([
      ["every id named", "&id=a&id=c", ["b"]],
      ["one id", "&id=a", ["b", "c"]],
      ["the whole list without an id", "", []],
    ])("restores %s", async (_label, query, remaining) => {
      const url = `http://localhost/api/models/disabled?providerAlias=el${query}`;
      expect((await disabledRoute.DELETE(new Request(url, { method: "DELETE" }))).status).toBe(200);
      expect(await disabledIds("el")).toEqual(remaining);
    });
  });
});
