// PUT /api/providers/[id] stores only a validated per-account TLS fingerprint.
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  checkProviderRoutingWrite,
  validateProviderRouting,
} from "open-sse/config/providerRouting.js";

const originalDataDir = process.env.DATA_DIR;
let tempDir;
let createConnection;
let updateConnection;
let getStoredConnection;

function request(method, url, body) {
  return new Request(url, {
    method,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
}

async function put(id, body) {
  const res = await updateConnection(
    request("PUT", `https://regent.local/api/providers/${id}`, body),
    {
      params: Promise.resolve({ id }),
    },
  );
  expect(res.status).toBe(200);
  return (await getStoredConnection(id)).providerSpecificData || {};
}

describe("per-account TLS fingerprint setting", () => {
  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-tls-api-"));
    process.env.DATA_DIR = tempDir;
    delete global._dbAdapter;
    vi.resetModules();
    vi.doMock("next/server", () => ({
      NextResponse: {
        json(body, init = {}) {
          return new Response(JSON.stringify(body), { status: init.status || 200 });
        },
      },
    }));
    ({ POST: createConnection } = await import("@/app/api/providers/route.js"));
    ({ PUT: updateConnection } = await import("@/app/api/providers/[id]/route.js"));
    ({ getProviderConnectionById: getStoredConnection } = await import("@/models/index.js"));
  });

  afterEach(() => {
    vi.doUnmock("next/server");
    vi.resetModules();
    global._dbAdapter?.instance?.close?.();
    delete global._dbAdapter;
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  async function createOpenAi() {
    const res = await createConnection(
      request("POST", "https://regent.local/api/providers", {
        provider: "openai",
        name: "tls test",
        apiKey: "sk-test",
      }),
    );
    expect(res.status).toBe(201);
    return (await res.json()).connection.id;
  }

  it("stores, keeps across unrelated edits, and clears the setting", async () => {
    const id = await createOpenAi();
    expect(
      (await put(id, { tlsImpersonation: { browser: "firefox", os: "windows" } })).tlsImpersonation,
    ).toEqual({
      browser: "firefox",
      os: "windows",
    });
    expect((await put(id, { name: "renamed" })).tlsImpersonation).toEqual({
      browser: "firefox",
      os: "windows",
    });
    expect((await put(id, { tlsImpersonation: null })).tlsImpersonation).toBeUndefined();
  });

  it("sanitizes values smuggled through providerSpecificData", async () => {
    const id = await createOpenAi();
    const psd = await put(id, {
      providerSpecificData: { tlsImpersonation: { browser: "x", os: "y", extra: 1 } },
    });
    expect(psd.tlsImpersonation).toEqual({ browser: "chrome", os: "macos" });
  });
});

// Same route, same pattern: the upstream routing object is validated before it is stored.
describe("per-connection upstream routing setting", () => {
  beforeEach(async () => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-routing-api-"));
    process.env.DATA_DIR = tempDir;
    delete global._dbAdapter;
    vi.resetModules();
    vi.doMock("next/server", () => ({
      NextResponse: {
        json(body, init = {}) {
          return new Response(JSON.stringify(body), { status: init.status || 200 });
        },
      },
    }));
    ({ POST: createConnection } = await import("@/app/api/providers/route.js"));
    ({ PUT: updateConnection } = await import("@/app/api/providers/[id]/route.js"));
    ({ getProviderConnectionById: getStoredConnection } = await import("@/models/index.js"));
  });

  afterEach(() => {
    vi.doUnmock("next/server");
    vi.resetModules();
    global._dbAdapter?.instance?.close?.();
    delete global._dbAdapter;
    fs.rmSync(tempDir, { recursive: true, force: true });
    if (originalDataDir === undefined) delete process.env.DATA_DIR;
    else process.env.DATA_DIR = originalDataDir;
  });

  async function createOpenRouter() {
    const res = await createConnection(
      request("POST", "https://regent.local/api/providers", {
        provider: "openrouter",
        name: "routing test",
        apiKey: "sk-or-test",
      }),
    );
    expect(res.status).toBe(201);
    return (await res.json()).connection.id;
  }

  it("stores, keeps across unrelated edits, and clears the setting", async () => {
    const id = await createOpenRouter();
    const routing = { only: ["google-vertex/global"], allow_fallbacks: false };
    expect((await put(id, { providerRouting: routing })).providerRouting).toEqual(routing);
    expect((await put(id, { name: "renamed" })).providerRouting).toEqual(routing);
    expect((await put(id, { providerRouting: null })).providerRouting).toBeUndefined();
  });

  async function putStatus(id, body) {
    const res = await updateConnection(
      request("PUT", `https://regent.local/api/providers/${id}`, body),
      {
        params: Promise.resolve({ id }),
      },
    );
    return { status: res.status, body: await res.json() };
  }

  it("rejects invalid routing on update with 400 and keeps the stored policy", async () => {
    const id = await createOpenRouter();
    const policy = { only: ["google-vertex/global"], allow_fallbacks: false };
    await put(id, { providerRouting: policy });
    const res = await putStatus(id, { providerRouting: { only: ["bad slug"] } });
    expect(res.status).toBe(400);
    expect(res.body.error).toBeTruthy();
    expect((await getStoredConnection(id)).providerSpecificData.providerRouting).toEqual(policy);
  });

  it("validates routing on create too: stores the validated value, refuses bad input", async () => {
    const create = async (provider, extra) => {
      const res = await createConnection(
        request("POST", "https://regent.local/api/providers", {
          provider,
          name: `c-${Math.random()}`,
          apiKey: "sk-test",
          ...extra,
        }),
      );
      return { status: res.status, body: await res.json() };
    };

    const ok = await create("openrouter", {
      providerRouting: { only: ["Google-Vertex/Global"], allow_fallbacks: false },
    });
    expect(ok.status).toBe(201);
    expect(
      (await getStoredConnection(ok.body.connection.id)).providerSpecificData.providerRouting,
    ).toEqual({ only: ["google-vertex/global"], allow_fallbacks: false });

    const nested = await create("openrouter", {
      providerSpecificData: { providerRouting: { order: "anthropic" } },
    });
    expect(nested.status).toBe(201);
    expect(
      (await getStoredConnection(nested.body.connection.id)).providerSpecificData.providerRouting,
    ).toEqual({ order: ["anthropic"] });

    const bad = await create("openrouter", { providerRouting: "anthropic" });
    expect(bad.status).toBe(400);
    expect(bad.body.error).toBeTruthy();

    const unsupported = await create("groq", {
      providerSpecificData: { providerRouting: { only: ["anthropic"] } },
    });
    expect(unsupported.status).toBe(400);
    expect(unsupported.body.error).toBeTruthy();
  });

  it("refuses routing for providers without the quirk and never keeps one there", async () => {
    const created = await createConnection(
      request("POST", "https://regent.local/api/providers", {
        provider: "openai",
        name: "no routing",
        apiKey: "sk-test",
      }),
    );
    const id = (await created.json()).connection.id;
    const res = await putStatus(id, { providerRouting: { only: ["anthropic"] } });
    expect(res.status).toBe(400);
    expect((await put(id, { providerRouting: null })).providerRouting).toBeUndefined();
  });
});

describe("providerRouting validation", () => {
  it("lowercases and deduplicates valid slugs", async () => {
    const slugArb = fc.stringMatching(/^[a-zA-Z0-9][a-zA-Z0-9._-]{0,12}$/);
    await fc.assert(
      fc.property(fc.array(slugArb, { minLength: 1, maxLength: 8 }), (slugs) => {
        const res = validateProviderRouting({
          only: [...slugs, ...slugs.map((s) => s.toUpperCase())],
        });
        expect(res.errors).toEqual([]);
        const expected = [...new Set(slugs.map((s) => s.toLowerCase()))];
        expect(res.routing.only).toEqual(expected);
      }),
      { numRuns: 30 },
    );
  });

  it("rejects non-object shapes, bad slugs, extra keys, bad allow_fallbacks, and over-limit lists", async () => {
    const hostile = [
      "anthropic, google-vertex",
      { only: ["google-vertex/global", "bad slug"] },
      { only: ["google-vertex/global/x"] },
      { only: ["anthropic"], allow_fallbacks: "false" },
      { only: ["anthropic"], sort: "price" },
      { ignore: Array.from({ length: 33 }, (_, i) => `p${i}`) },
    ];
    for (const value of hostile) {
      expect(validateProviderRouting(value).errors.length, JSON.stringify(value)).toBeGreaterThan(
        0,
      );
    }
    expect(
      checkProviderRoutingWrite("openrouter", {
        providerSpecificData: { providerRouting: { order: ["x/y/z"] } },
      }).error,
    ).toBeTruthy();
    const slugWord = fc.stringMatching(/^[a-z0-9]{1,8}$/);
    const badSlugArb = fc.oneof(
      fc.constantFrom("", " ", "\t"),
      fc.tuple(slugWord, fc.constantFrom(" ", "\t", "\n"), slugWord).map(([a, ws, b]) => `${a}${ws}${b}`),
      fc.tuple(fc.constantFrom(".", "-", "/"), slugWord).map(([prefix, w]) => `${prefix}${w}`),
      fc.tuple(slugWord, slugWord, slugWord).map(([a, b, c]) => `${a}/${b}/${c}`),
      slugWord.map((a) => `${a}/`),
      fc.tuple(slugWord, fc.constantFrom("@", "!", ":", "?", "#", "$", ";"), slugWord).map(([a, ch, b]) => `${a}${ch}${b}`),
    );
    await fc.assert(
      fc.property(badSlugArb, (badSlug) => {
        expect(validateProviderRouting({ only: [badSlug] }).errors.length).toBeGreaterThan(0);
      }),
      { numRuns: 40 },
    );
  });
});
