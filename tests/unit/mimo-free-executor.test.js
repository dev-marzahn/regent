import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

import { MimoFreeExecutor, MIMO_SYSTEM_MARKER } from "../../open-sse/executors/mimo-free.js";
import { getExecutor } from "../../open-sse/executors/index.js";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { PROVIDER_MODELS, PROVIDER_ID_TO_ALIAS } from "../../open-sse/config/providerModels.js";
import { FREE_PROVIDERS } from "../../src/shared/constants/providers.js";

const BOOTSTRAP_URL = "https://api.xiaomimimo.com/api/free-ai/bootstrap";
const CHAT_URL = PROVIDERS["mimo-free"].baseUrl;

function jsonResponse(data, { ok = true, status = 200 } = {}) {
  return { ok, status, json: async () => data };
}

function makeJwt(expSec) {
  const header = Buffer.from(JSON.stringify({ alg: "HS256" })).toString("base64url");
  const payload = Buffer.from(JSON.stringify({ exp: expSec })).toString("base64url");
  return `${header}.${payload}.sig`;
}

let clockMs = Date.UTC(2027, 0, 1, 0, 0, 0);

beforeEach(() => {
  fetchMock.mockReset();
  vi.useFakeTimers();
  clockMs += 10_000_000;
  vi.setSystemTime(clockMs);
});

afterEach(() => {
  vi.useRealTimers();
});

describe("MimoFreeExecutor", () => {
  it("builds the free-ai chat URL and distinct ses_ session affinity headers per instance", () => {
    const first = new MimoFreeExecutor();
    const second = new MimoFreeExecutor();

    expect(first.buildUrl()).toBe(CHAT_URL);

    const h1 = first.buildHeaders({}, true);
    const h2 = second.buildHeaders({}, true);
    expect(h1["X-Mimo-Source"]).toBe("mimocode-cli-free");
    expect(h1.Accept).toBe("text/event-stream");
    expect(h1["x-session-affinity"]).toMatch(/^ses_[a-z0-9]{24}$/);
    expect(h2["x-session-affinity"]).toMatch(/^ses_[a-z0-9]{24}$/);
    expect(h1["x-session-affinity"]).not.toBe(h2["x-session-affinity"]);
  });

  it("injects the system marker idempotently while preserving caller prompts and non-message bodies", () => {
    const exec = new MimoFreeExecutor();

    const noSystem = exec.transformRequest("mimo-auto", {
      messages: [{ role: "user", content: "write a haiku" }],
    });
    expect(noSystem.messages[0]).toEqual({ role: "system", content: MIMO_SYSTEM_MARKER });
    expect(noSystem.messages[1]).toEqual({ role: "user", content: "write a haiku" });

    const withSystem = exec.transformRequest("mimo-auto", {
      messages: [
        { role: "system", content: "You are a pirate." },
        { role: "user", content: "hi" },
      ],
    });
    const sys = withSystem.messages
      .filter((m) => m.role === "system")
      .map((m) => m.content)
      .join("\n");
    expect(sys).toContain(MIMO_SYSTEM_MARKER);
    expect(sys).toContain("You are a pirate.");

    const alreadyMarked = exec.transformRequest("mimo-auto", {
      messages: [
        { role: "system", content: `${MIMO_SYSTEM_MARKER}\nExtra.` },
        { role: "user", content: "hi" },
      ],
    });
    expect(
      alreadyMarked.messages.filter(
        (m) => m.role === "system" && m.content.includes(MIMO_SYSTEM_MARKER),
      ),
    ).toHaveLength(1);

    const legacy = { prompt: "legacy" };
    expect(exec.transformRequest("mimo-auto", legacy)).toBe(legacy);
  });

  it("bootstraps with a deterministic 64-hex fingerprint, caches valid JWT, and re-fetches near expiry", async () => {
    const exec = new MimoFreeExecutor();
    const expSec = Math.floor(Date.now() / 1000) + 3600;
    const firstJwt = makeJwt(expSec);
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ jwt: firstJwt }))
      .mockResolvedValueOnce({ ok: true, status: 200 })
      .mockResolvedValueOnce({ ok: true, status: 200 });

    const first = await exec.execute({
      model: "mimo-auto",
      body: { model: "mimo-auto", stream: true, messages: [{ role: "user", content: "hi" }] },
      stream: true,
      credentials: {},
    });
    expect(first.url).toBe(CHAT_URL);
    expect(first.headers.Authorization).toBe(`Bearer ${firstJwt}`);
    expect(first.transformedBody.messages[0].content).toContain(MIMO_SYSTEM_MARKER);
    expect(fetchMock.mock.calls[0][0]).toBe(BOOTSTRAP_URL);
    const fp1 = JSON.parse(fetchMock.mock.calls[0][1].body).client;
    expect(fp1).toMatch(/^[a-f0-9]{64}$/);

    await exec.execute({
      model: "mimo-auto",
      body: { messages: [{ role: "user", content: "second" }] },
      stream: true,
      credentials: {},
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);

    vi.setSystemTime((expSec - 100) * 1000);
    const freshJwt = makeJwt(expSec + 3600);
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ jwt: freshJwt }))
      .mockResolvedValueOnce({ ok: true, status: 200 });

    const refreshed = await exec.execute({
      model: "mimo-auto",
      body: { messages: [{ role: "user", content: "third" }] },
      stream: true,
      credentials: {},
    });
    expect(refreshed.headers.Authorization).toBe(`Bearer ${freshJwt}`);
    expect(JSON.parse(fetchMock.mock.calls[3][1].body).client).toBe(fp1);
  });

  it("caches an unparseable JWT using the fallback TTL and retries once on chat 403", async () => {
    const exec = new MimoFreeExecutor();
    fetchMock
      .mockResolvedValueOnce(jsonResponse({ jwt: "not-a-jwt" }))
      .mockResolvedValueOnce({ ok: false, status: 403 })
      .mockResolvedValueOnce(jsonResponse({ jwt: makeJwt(Math.floor(Date.now() / 1000) + 3600) }))
      .mockResolvedValueOnce({ ok: true, status: 200 });

    const { response } = await exec.execute({
      model: "mimo-auto",
      body: { messages: [{ role: "user", content: "hi" }] },
      stream: true,
      credentials: {},
    });
    expect(response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("surfaces bootstrap HTTP failures and missing JWT responses", async () => {
    const exec = new MimoFreeExecutor();

    fetchMock.mockResolvedValueOnce(jsonResponse({}, { ok: false, status: 403 }));
    await expect(
      exec.execute({ model: "mimo-auto", body: { messages: [] }, stream: true, credentials: {} }),
    ).rejects.toThrow(/bootstrap failed: 403/);

    fetchMock.mockResolvedValueOnce(jsonResponse({ expiresIn: 3600 }));
    await expect(
      exec.execute({ model: "mimo-auto", body: { messages: [] }, stream: true, credentials: {} }),
    ).rejects.toThrow(/no JWT/);
  });
});

describe("MiMo Free provider registration", () => {
  it("registers executor, no-auth provider config, alias, model, and dashboard entry", () => {
    expect(getExecutor("mimo-free")).toBeInstanceOf(MimoFreeExecutor);
    expect(getExecutor("mmf")).toBeInstanceOf(MimoFreeExecutor);
    expect(PROVIDERS["mimo-free"]?.noAuth).toBe(true);
    expect(PROVIDERS.mmf?.noAuth).toBe(true);
    expect(PROVIDER_MODELS.mmf.map((m) => m.id)).toEqual(["mimo-auto"]);
    expect(PROVIDER_ID_TO_ALIAS["mimo-free"]).toBe("mmf");
    expect(FREE_PROVIDERS["mimo-free"]?.alias).toBe("mmf");
    expect(FREE_PROVIDERS["mimo-free"]?.noAuth).toBe(true);
  });
});
