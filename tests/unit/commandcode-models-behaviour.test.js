import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
  afterEach,
  vi,
} from "vite-plus/test";
import * as fc from "fast-check";
import {
  COMMANDCODE_MODELS_URL,
  parseCommandCodeModels,
  resolveCommandCodeModels,
} from "open-sse/services/commandcodeModels.js";

const CATALOG = {
  catalogVersion: "catalog-abc123",
  object: "list",
  refreshAfterSeconds: 900,
  data: [
    {
      id: "claude-sonnet-5-5",
      name: "Claude Sonnet 5.5",
      context_length: 1000000,
      inputModalities: ["text", "image"],
      reasoningEfforts: ["low", "medium", "high"],
      display: { label: "Claude Sonnet 5.5", description: "best combo of speed & intelligence" },
    },
    {
      id: "deepseek/deepseek-v4.1-flash-fast",
      name: "DeepSeek V4.1 Flash Fast",
      context_length: 1000000,
      maxOutputTokens: 262144,
      inputModalities: ["text"],
      reasoningEfforts: null,
      display: {
        label: "DeepSeek V4.1 Flash Fast (latest)",
        description: "High throughput V4.1 Flash",
      },
    },
    {
      id: "stealth/glyph-cluster:free",
      hidden: true,
      context_length: 256000,
      inputModalities: ["text"],
      reasoningEfforts: ["high"],
      display: { label: "Glyph Cluster" },
    },
  ],
};

describe("parseCommandCodeModels", () => {
  it("maps catalog rows to dashboard rows with display copy and capability flags", () => {
    const [sonnet, flash] = parseCommandCodeModels(CATALOG);

    expect(sonnet).toEqual({
      id: "claude-sonnet-5-5",
      name: "Claude Sonnet 5.5",
      description: "best combo of speed & intelligence",
      contextLength: 1000000,
      maxOutputTokens: undefined,
      isVL: true,
      isReasoning: true,
    });
    expect(flash).toEqual({
      id: "deepseek/deepseek-v4.1-flash-fast",
      name: "DeepSeek V4.1 Flash Fast (latest)",
      description: "High throughput V4.1 Flash",
      contextLength: 1000000,
      maxOutputTokens: 262144,
      isVL: false,
      isReasoning: false,
    });
  });

  it("drops hidden aliases the vendor CLI keeps out of its picker", () => {
    expect(parseCommandCodeModels(CATALOG).map((m) => m.id)).not.toContain(
      "stealth/glyph-cluster:free",
    );
  });

  it("falls back from display label to name to id", () => {
    const names = parseCommandCodeModels({
      data: [
        { id: "a", name: "Name A", display: { label: "Label A" } },
        { id: "b", name: "Name B" },
        { id: "c" },
      ],
    }).map((m) => m.name);

    expect(names).toEqual(["Label A", "Name B", "c"]);
  });

  it.each([
    undefined,
    null,
    {},
    { data: "nope" },
    { data: [] },
    { data: [null, {}, { hidden: true }] },
  ])("returns no rows for the unusable catalog %j", (catalog) => {
    expect(parseCommandCodeModels(catalog)).toEqual([]);
  });

  it("keeps exactly the visible rows and derives capability flags from modalities and efforts", async () => {
    const rowArb = fc.record(
      {
        id: fc.stringMatching(/^[a-z0-9/.:-]{1,12}$/),
        hidden: fc.boolean(),
        inputModalities: fc.array(fc.constantFrom("text", "image", "audio"), { maxLength: 3 }),
        reasoningEfforts: fc.option(
          fc.array(fc.constantFrom("low", "medium", "high"), { maxLength: 3 }),
          { nil: null },
        ),
      },
      { requiredKeys: ["id"] },
    );

    await fc.assert(
      fc.property(fc.array(rowArb, { maxLength: 8 }), (rows) => {
        const parsed = parseCommandCodeModels({ data: rows });
        const visible = rows.filter((row) => !row.hidden);

        expect(parsed.map((m) => m.id)).toEqual(visible.map((row) => row.id));
        parsed.forEach((model, index) => {
          expect(model.isVL).toBe((visible[index].inputModalities ?? []).includes("image"));
          expect(model.isReasoning).toBe((visible[index].reasoningEfforts ?? []).length > 0);
        });
      }),
    );
  });
});

describe("resolveCommandCodeModels", () => {
  it("fetches the public catalog identifying as the CommandCode CLI", async () => {
    const fetchImpl = vi.fn(async () => Response.json(CATALOG));

    const result = await resolveCommandCodeModels(fetchImpl);

    expect(result.models.map((m) => m.id)).toEqual([
      "claude-sonnet-5-5",
      "deepseek/deepseek-v4.1-flash-fast",
    ]);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, options] = fetchImpl.mock.calls[0];
    expect(url).toBe(COMMANDCODE_MODELS_URL);
    expect(options.method).toBe("GET");
    expect(options.headers["x-command-code-version"]).toBe("1.96.1");
    expect(options.headers["x-cli-surface"]).toBe("cli");
  });

  it.each([
    { name: "a non-2xx answer", fetchImpl: async () => new Response("boom", { status: 500 }) },
    { name: "a network failure", fetchImpl: async () => Promise.reject(new Error("offline")) },
    { name: "a malformed body", fetchImpl: async () => new Response("not json", { status: 200 }) },
    {
      name: "a catalog with only hidden rows",
      fetchImpl: async () => Response.json({ data: [{ id: "x", hidden: true }] }),
    },
  ])("returns null on $name so callers fall back to the static list", async ({ fetchImpl }) => {
    await expect(resolveCommandCodeModels(fetchImpl)).resolves.toBeNull();
  });
});

describe("CommandCode live models over the dashboard and gateway routes", () => {
  const stub = { mode: "ok", calls: [] };
  const originalDataDir = process.env.DATA_DIR;
  let GET;
  let createProviderConnection;

  beforeEach(() => {
    stub.mode = "ok";
    stub.calls.length = 0;
    vi.stubGlobal("fetch", async (url, options) => {
      const href = String(url);
      stub.calls.push({ url: href, headers: options?.headers || {} });
      if (href !== COMMANDCODE_MODELS_URL) return new Response("unexpected url", { status: 404 });
      if (stub.mode === "error") return new Response("boom", { status: 500 });
      return Response.json(CATALOG);
    });
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  beforeAll(async () => {
    process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "9router-commandcode-live-"));
    vi.resetModules();
    ({ GET } = await import("@/app/api/providers/[id]/models/route.js"));
    ({ createProviderConnection } = await import("@/models/index.js"));
  });

  afterAll(() => {
    try {
      fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
    } catch {}
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  async function seedCommandCode(n) {
    return createProviderConnection({
      provider: "commandcode",
      authType: "apikey",
      name: `commandcode-live-${n}-${Date.now()}`,
      apiKey: `user_live_${n}_${Date.now()}`,
      testStatus: "active",
    });
  }

  async function getModels(connectionId) {
    const req = new Request(`http://localhost/api/providers/${connectionId}/models`);
    return GET(req, { params: Promise.resolve({ id: connectionId }) });
  }

  it("serves the live catalog to the dashboard without leaking the key, then advertises it on /v1/models", async () => {
    const conn = await seedCommandCode("m1");
    const res = await getModels(conn.id);
    expect(res.status).toBe(200);

    const data = await res.json();
    expect(data.models.map((m) => m.id).sort()).toEqual([
      "claude-sonnet-5-5",
      "deepseek/deepseek-v4.1-flash-fast",
    ]);
    expect(data.models.find((m) => m.id === "claude-sonnet-5-5")).toMatchObject({
      name: "Claude Sonnet 5.5",
      isVL: true,
      isReasoning: true,
    });
    expect(JSON.stringify(data)).not.toContain(conn.apiKey);
    expect(stub.calls.map((c) => c.url)).toEqual([COMMANDCODE_MODELS_URL]);

    const { buildModelsList } = await import("@/app/api/v1/models/modelsList.js");
    const ids = (await buildModelsList(["llm"])).map((m) => m.id);
    expect(ids).toContain("cmc/claude-sonnet-5-5");
    expect(ids).toContain("cmc/deepseek/deepseek-v4.1-flash-fast");
    expect(ids).not.toContain("cmc/stealth/glyph-cluster:free");
  });

  it("falls back to the static catalog with a warning when the upstream fails", async () => {
    stub.mode = "error";
    const conn = await seedCommandCode("e1");
    const res = await getModels(conn.id);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.warning).toMatch(/no live models/i);
    expect(data.models.length).toBeGreaterThan(0);
  });

  it("404s for an unknown connection", async () => {
    const res = await getModels("00000000-0000-0000-0000-000000000000");
    expect(res.status).toBe(404);
  });
});
