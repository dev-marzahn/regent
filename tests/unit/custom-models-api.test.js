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
let db;
let buildModelsList;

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
    db = await import("@/lib/db/index.js");
    ({ buildModelsList } = await import("@/app/api/v1/models/modelsList.js"));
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

  it("adding a stored model again changes only the capabilities it names, and PATCH replaces them", async () => {
    const stored = {
      providerAlias: "kr",
      id: "m",
      type: "llm",
      name: "Mine",
      caps: { vision: true, reasoning: false },
    };
    storeRow("customModels", "kr|m|llm", stored);
    const sent = { providerAlias: "kr", id: "m", caps: { reasoning: true } };

    await POST(req(sent));
    expect(await savedModels()).toEqual([{ ...stored, caps: { vision: true, reasoning: true } }]);

    await PATCH(req(sent, "PATCH"));
    expect(await savedModels()).toEqual([{ ...stored, caps: { reasoning: true } }]);
  });

  it("adding a stored transcription model again keeps the transport it doesn't name", async () => {
    const model = { providerAlias: "kr", id: "m", type: "stt" };
    const transport = "gemini-live";
    await POST(req({ ...model, transport }));

    await POST(req({ ...model, name: "Renamed" }));

    expect(await savedModels()).toEqual([{ ...model, name: "Renamed", transport }]);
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

    it("adding a model with keepDisabled stores it and leaves the list alone", async () => {
      await POST(req({ providerAlias: "el", id: "b", type: "stt", keepDisabled: true }));
      expect(await savedModels()).toEqual([
        { providerAlias: "el", id: "b", type: "stt", name: "b" },
      ]);
      expect(await disabledIds("el")).toEqual(["a", "b", "c"]);
    });

    it.each(["true", 1, null])("keepDisabled: %j counts as not given", async (keepDisabled) => {
      await POST(req({ providerAlias: "el", id: "b", type: "stt", keepDisabled }));
      expect(await disabledIds("el")).toEqual(["a", "c"]);
    });

    it("a custom provider whose prefix is a built-in alias restores nothing there", async () => {
      const id = "openai-compatible-shadow";
      await db.createProviderNode({ id, type: "openai-compatible", name: "Shadow", prefix: "el" });
      storeRow("disabledModels", id, ["b"]);

      await POST(req({ providerAlias: id, id: "b" }));

      expect(await disabledIds(id)).toEqual([]);
      expect(await disabledIds("el")).toEqual(["a", "b", "c"]);
    });

    it.each([
      ["model", "customModels", "INSERT"],
      ["restore", "disabledModels", "UPDATE"],
    ])("stores neither when the %s write of a chat model fails", async (_label, scope, operation) => {
      const { raw } = global._dbAdapter.instance;
      raw.exec(
        `CREATE TRIGGER refuse_write BEFORE ${operation} ON kv WHEN NEW.scope = '${scope}' BEGIN SELECT RAISE(ABORT, 'refused'); END`,
      );
      try {
        const res = await POST(req({ providerAlias: "el", id: "b", type: "llm" }));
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

  describe("two custom providers on one prefix", () => {
    const chat = "openai-compatible-chat-twin";
    const embedding = "custom-embedding-twin";
    const names = [chat, embedding, "twin"];

    beforeAll(async () => {
      for (const [id, type] of [
        [chat, "openai-compatible"],
        [embedding, "custom-embedding"],
      ]) {
        await db.createProviderNode({ id, type, name: id, prefix: "twin" });
      }
    });

    it.each(names)("adding under %s restores the model under that name only", async (addedUnder) => {
      for (const name of names) storeRow("disabledModels", name, ["new-model", "kept"]);

      expect((await POST(req({ providerAlias: addedUnder, id: "new-model" }))).status).toBe(200);

      for (const name of names) {
        expect(await disabledIds(name)).toEqual(
          name === addedUnder ? ["kept"] : ["new-model", "kept"],
        );
      }
    });
  });

  describe("adding a disabled model offers it again", () => {
    const customProvider = "openai-compatible-acme";
    const providers = [
      ["llm", "cx", "codex"],
      ["stt", "dg", "deepgram"],
      ["embedding", "jina", "jina-ai"],
      ["image", "fal", "fal-ai"],
      ["llm", "acme", customProvider],
    ];

    beforeAll(async () => {
      await db.createProviderNode({
        id: customProvider,
        type: "openai-compatible",
        name: "Acme",
        prefix: "acme",
      });
      for (const [, prefix, provider] of providers) {
        await db.createProviderConnection({
          provider,
          authType: "apikey",
          name: provider,
          apiKey: "demo",
          providerSpecificData: { enabledModels: ["other"], prefix },
        });
      }
    });

    it.each(providers)("in the %s list of %s (%s)", async (type, alias, provider) => {
      const offered = async () =>
        (await buildModelsList([type])).map((m) => m.id).includes(`${alias}/new-model`);

      for (const disabledUnder of [alias, provider]) {
        for (const addedUnder of [alias, provider]) {
          await clearModels();
          storeRow("disabledModels", disabledUnder, ["new-model", "kept"]);
          storeRow("disabledModels", "openai", ["new-model"]);
          const model = { providerAlias: addedUnder, id: "new-model", type };

          await POST(req({ ...model, keepDisabled: true }));
          expect(await offered()).toBe(false);

          await POST(req(model));
          expect(await offered()).toBe(true);
          expect(await disabledIds(disabledUnder)).toEqual(["kept"]);
          expect(await disabledIds("openai")).toEqual(["new-model"]);
        }
      }
    });
  });
});
