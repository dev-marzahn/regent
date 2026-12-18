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

const stub = vi.hoisted(() => {
  const nativeFetch = globalThis.fetch.bind(globalThis);
  return { mode: "ok", calls: [], nativeFetch };
});
vi.mock("open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: async (url, options) => {
    const u = String(url);
    stub.calls.push(u);
    if (u.includes("cloud.zed.dev/client/users/me")) {
      return Response.json({ default_organization_id: "org-1" });
    }
    if (u.includes("cloud.zed.dev/client/llm_tokens")) {
      return Response.json({ token: "llm-token" });
    }
    if (u.includes("cloud.zed.dev/models")) {
      if (stub.mode === "error") return new Response("boom", { status: 500 });
      if (stub.mode === "empty") return Response.json({ models: [] });
      return Response.json(stub.catalog);
    }
    return stub.nativeFetch(url, options);
  },
  default: async (url, options) => stub.nativeFetch(url, options),
}));

stub.catalog = {
  models: [
    {
      id: "claude-opus-4-live",
      display_name: "Claude Opus Live",
      provider: "anthropic",
      max_token_count: 200000,
      max_output_tokens: 32000,
      supports_tools: true,
      supports_images: true,
      supports_thinking: true,
      is_disabled: false,
    },
    {
      id: "gpt-live",
      display_name: "GPT Live",
      provider: "openai",
      max_token_count: 128000,
      max_output_tokens: 16384,
      supports_tools: true,
      is_disabled: false,
    },
    {
      id: "retired-model",
      display_name: "Retired",
      provider: "openai",
      is_disabled: true,
    },
  ],
  default_model: "claude-opus-4-live",
};

beforeEach(() => {
  stub.mode = "ok";
  stub.calls.length = 0;
});
afterEach(() => {
  vi.restoreAllMocks();
});

const originalDataDir = process.env.DATA_DIR;
let GET;
let createProviderConnection;

beforeAll(async () => {
  process.env.DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "regent-zed-live-"));
  vi.resetModules();
  ({ GET } = await import("@/app/api/providers/[id]/models/route.js"));
  ({ createProviderConnection } = await import("@/models/index.js"));
});

afterAll(() => {
  fs.rmSync(process.env.DATA_DIR, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

async function seedZed(n) {
  return createProviderConnection({
    provider: "zed",
    authType: "oauth",
    accessToken: `tok-live-${n}-${Date.now()}`,
    email: `zed-live-${n}-${Date.now()}@example.com`,
    providerSpecificData: { userId: `u-${n}`, systemId: `sys-${n}` },
    testStatus: "active",
  });
}

async function getModels(connectionId) {
  const req = new Request(`http://localhost/api/providers/${connectionId}/models`);
  return GET(req, { params: Promise.resolve({ id: connectionId }) });
}

describe("GET /api/providers/[id]/models for Zed", () => {
  it("returns enabled models with preserved metadata, excludes disabled entries, and leaks no secrets", async () => {
    const conn = await seedZed("m1");
    const res = await getModels(conn.id);
    expect(res.status).toBe(200);
    const data = await res.json();
    expect(data.models.map((m) => m.id).sort()).toEqual(["claude-opus-4-live", "gpt-live"]);
    expect(data.models.some((m) => m.id === "retired-model")).toBe(false);
    const opus = data.models.find((m) => m.id === "claude-opus-4-live");
    expect(opus.name).toBe("Claude Opus Live");
    expect(opus.contextLength).toBe(200000);
    expect(opus.maxOutputTokens).toBe(32000);
    expect(opus.supportsTools).toBe(true);
    expect(opus.supportsImages).toBe(true);
    expect(opus.supportsThinking).toBe(true);
    expect(JSON.stringify(data)).not.toContain(conn.accessToken);
    expect(JSON.stringify(data)).not.toContain("tok-live");
  });

  it("returns an explicit warning when the live catalog is empty", async () => {
    stub.mode = "empty";
    const emptyConn = await seedZed("m3");
    const emptyRes = await getModels(emptyConn.id);
    expect(emptyRes.status).toBe(200);
    const emptyData = await emptyRes.json();
    expect(emptyData.models).toEqual([]);
    expect(emptyData.warning).toMatch(/no live models/i);
  });

  it("returns an explicit warning when the Zed resolver fails", async () => {
    stub.mode = "error";
    const errConn = await seedZed("m4");
    const errRes = await getModels(errConn.id);
    expect(errRes.status).toBe(200);
    const errData = await errRes.json();
    expect(errData.models).toEqual([]);
    expect(errData.warning).toMatch(/failed to fetch zed models/i);
  });

  it("returns 404 for unknown connections", async () => {
    expect((await getModels("00000000-0000-0000-0000-000000000000")).status).toBe(404);
  });

  it("returns 400 for providers without a models config", async () => {
    const unsupported = await createProviderConnection({
      provider: "kimi-coding",
      authType: "apikey",
      apiKey: "sk-kimi",
      testStatus: "active",
    });
    expect(unsupported?.id).toBeTruthy();
    expect((await getModels(unsupported.id)).status).toBe(400);
  });
});
