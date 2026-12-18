import { describe, it, expect, beforeEach, afterEach, vi } from "vite-plus/test";

const mocks = vi.hoisted(() => ({
  getApiKeys: vi.fn(),
  getConsistentMachineId: vi.fn(),
}));

vi.mock("@/lib/localDb", () => ({
  getApiKeys: mocks.getApiKeys,
  getComboByName: async (name) => name === "Main" ? { name, models: ["custom/model"] } : null,
  getProviderNodes: async ({ type } = {}) => type === "openai-compatible"
    ? [{ id: "openai-compatible-chat-test", prefix: "custom" }]
    : [],
}));

vi.mock("@/lib/db/repos/combosRepo.js", () => ({ getCombos: async () => [{ name: "Main" }] }));

vi.mock("@/shared/utils/machineId", () => ({
  getConsistentMachineId: mocks.getConsistentMachineId,
}));

vi.mock("next/server", () => ({
  NextResponse: {
    json(body, init = {}) {
      return new Response(JSON.stringify(body), {
        status: init.status || 200,
        headers: { "Content-Type": "application/json" },
      });
    },
  },
}));

import { POST } from "../../src/app/api/models/test/route.js";

const originalFetch = global.fetch;

describe("model test route kind routing", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getApiKeys.mockResolvedValue([{ key: "sk-internal", isActive: true }]);
    mocks.getConsistentMachineId.mockResolvedValue("cli-token");
    global.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      created: 1,
      data: [{ b64_json: "abc" }],
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("selects an active key that allows the compatible provider prefix for a stored model ID", async () => {
    mocks.getApiKeys.mockResolvedValue([
      { key: "sk-unrelated", isActive: true, access: { restricted: true, allow: ["openai/other"] } },
      { key: "sk-inactive", isActive: false, access: { restricted: true, allow: ["custom/model"] } },
      { key: "sk-compatible", isActive: true, access: { restricted: true, allow: ["custom/model"] } },
    ]);
    global.fetch.mockImplementation(async (_url, options) => options.headers.Authorization === "Bearer sk-compatible"
      ? Response.json({ choices: [{ message: { content: "OK" } }] })
      : Response.json({ error: { message: "Model is not allowed" } }, { status: 403 }));
    const response = await POST(new Request("http://localhost/api/models/test", {
      method: "POST",
      body: JSON.stringify({ model: "openai-compatible-chat-test/model" }),
    }));
    expect(await response.json()).toMatchObject({ ok: true });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/chat/completions"),
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer sk-compatible" }) }),
    );
  });

  it("skips expired keys and checks a prefixed combo by its stored name", async () => {
    mocks.getApiKeys.mockResolvedValue([
      { key: "expired", isActive: true, expiresAt: "2000-01-01T00:00:00Z" },
      { key: "other", isActive: true, access: { restricted: true, allow: [] } },
      { key: "allowed", isActive: true, access: { restricted: true, allow: ["Main"] } },
    ]);
    global.fetch.mockResolvedValue(Response.json({ choices: [{ message: { content: "OK" } }] }));
    const response = await POST(new Request("http://localhost/api/models/test", {
      method: "POST",
      body: JSON.stringify({ model: "combo/Main" }),
    }));
    expect(await response.json()).toMatchObject({ ok: true });
    const [, request] = global.fetch.mock.calls[0];
    expect(request.headers.Authorization).toBe("Bearer allowed");
    expect(JSON.parse(request.body).model).toBe("combo/Main");
  });

  it("matches the chat context marker when selecting a restricted key", async () => {
    mocks.getApiKeys.mockResolvedValue([
      { key: "sk-base", isActive: true, access: { restricted: true, allow: ["custom/model"] } },
      { key: "sk-marker", isActive: true, access: { restricted: true, allow: ["custom/model[1m]"] } },
    ]);
    global.fetch.mockImplementation(async (_url, options) => options.headers.Authorization === "Bearer sk-base"
      ? Response.json({ choices: [{ message: { content: "OK" } }] })
      : Response.json({ error: { message: "Model is not allowed" } }, { status: 403 }));
    const response = await POST(new Request("http://localhost/api/models/test", {
      method: "POST",
      body: JSON.stringify({ model: "openai-compatible-chat-test/model[1m]" }),
    }));
    expect(await response.json()).toMatchObject({ ok: true });
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/chat/completions"),
      expect.objectContaining({ headers: expect.objectContaining({ Authorization: "Bearer sk-base" }) }),
    );
  });

  it("routes image model tests to /api/v1/images/generations", async () => {

    const req = new Request("http://localhost/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "hf/black-forest-labs/FLUX.1-schnell",
        kind: "image",
      }),
    });

    const res = await POST(req);
    const body = await res.json();

    expect(body.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/images/generations"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          model: "hf/black-forest-labs/FLUX.1-schnell",
          prompt: "test",
        }),
      })
    );
  });

  it("routes embedding model tests to /api/v1/embeddings", async () => {
    global.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      data: [{ embedding: [0.1, 0.2] }],
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));


    const req = new Request("http://localhost/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "voyage/voyage-3-large",
        kind: "embedding",
      }),
    });

    const res = await POST(req);
    const body = await res.json();

    expect(body.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/embeddings"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          model: "voyage/voyage-3-large",
          input: "test",
        }),
      })
    );
  });

  it("fails embedding model tests when provider returns no embedding data", async () => {
    global.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      data: [{ embedding: null }],
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));


    const req = new Request("http://localhost/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "voyage/voyage-3-large",
        kind: "embedding",
      }),
    });

    const res = await POST(req);
    const body = await res.json();

    expect(body.ok).toBe(false);
    expect(body.error).toBe("Provider returned no embedding data");
  });

  it("routes stt model tests to /api/v1/audio/transcriptions", async () => {
    global.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      text: "test",
    }), {
      status: 200,
      headers: { "Content-Type": "application/json" },
    }));


    const req = new Request("http://localhost/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "hf/openai/whisper-small",
        kind: "stt",
      }),
    });

    const res = await POST(req);
    const body = await res.json();

    expect(body.ok).toBe(true);
    expect(global.fetch).toHaveBeenCalledWith(
      expect.stringContaining("/api/v1/audio/transcriptions"),
      expect.objectContaining({
        method: "POST",
        body: expect.any(FormData),
      })
    );
  });

  it("returns formatted HTTP errors for non-2xx embedding responses", async () => {
    global.fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      error: { message: "bad upstream" },
    }), {
      status: 502,
      headers: { "Content-Type": "application/json" },
    }));


    const req = new Request("http://localhost/api/models/test", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        model: "voyage/voyage-3-large",
        kind: "embedding",
      }),
    });

    const res = await POST(req);
    const body = await res.json();

    expect(body.ok).toBe(false);
    expect(body.status).toBe(502);
    expect(body.error).toBe("HTTP 502: bad upstream");
  });
});
