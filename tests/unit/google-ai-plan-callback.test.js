import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const exchange = vi.hoisted(() => ({ calls: [], gate: Promise.resolve(), failure: null }));

vi.mock("@/lib/oauth/providers.js", () => ({
  exchangeTokens: async (provider, code, redirectUri, codeVerifier, state) => {
    exchange.calls.push({ provider, code, redirectUri, codeVerifier, state });
    await exchange.gate;
    if (exchange.failure) throw new Error(exchange.failure);
    return {
      accessToken: "access-1",
      refreshToken: "refresh-1",
      expiresIn: 3600,
      email: "demo@example.com",
      providerSpecificData: { sub: "sub-1" },
    };
  },
}));

const STATE_A = "state-a-0123456789abcdef";
const STATE_B = "state-b-0123456789abcdef";
const VERIFIER = "v".repeat(43);

let tempDir;
const originalDataDir = process.env.DATA_DIR;

beforeAll(() => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-google-callback-"));
  process.env.DATA_DIR = tempDir;
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

let modules;

beforeEach(async () => {
  vi.resetModules();
  exchange.calls = [];
  exchange.gate = Promise.resolve();
  exchange.failure = null;
  const db = await import("@/lib/db/index.js");
  await db.initDb();
  modules = {
    db,
    models: await import("@/models"),
    signIn: await import("../../src/lib/oauth/utils/googleAiPlanSignIn.js"),
  };
  await modules.models.deleteProviderConnectionsByProvider("google-ai-plan");
  await modules.models.deleteProviderConnectionsByProvider("chatgpt");
});

afterEach(() => {
  modules.signIn.stopGoogleAiPlanProxy();
});

function callback(port, query, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: `/oauth2callback?${new URLSearchParams(query)}`, headers },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function startProxy() {
  const proxy = await modules.signIn.startGoogleAiPlanProxy();
  expect(proxy.success).toBe(true);
  return proxy;
}

function register(proxy, state, extra = {}) {
  return modules.signIn.registerGoogleAiPlanSession({
    state,
    codeVerifier: VERIFIER,
    redirectUri: proxy.callbackUrl,
    ...extra,
  });
}

const googleConnections = async () =>
  (await modules.models.getProviderConnections({ provider: "google-ai-plan" }));

describe("Google AI plan callback sessions", () => {
  it("registers only a session whose redirect is this listener's callback", async () => {
    const proxy = await startProxy();
    expect(register(proxy, STATE_A, { redirectUri: "https://evil.example/oauth2callback" })).toBe(false);
    expect(register(proxy, STATE_A)).toBe(true);
  });

  it("registers nothing while no listener runs and rejects malformed values", async () => {
    expect(
      modules.signIn.registerGoogleAiPlanSession({
        state: STATE_A,
        codeVerifier: VERIFIER,
        redirectUri: "http://127.0.0.1:1/oauth2callback",
      }),
    ).toBe(false);
    const proxy = await startProxy();
    expect(register(proxy, "bad state")).toBe(false);
    expect(register(proxy, STATE_A, { codeVerifier: "short" })).toBe(false);
    expect(register(proxy, STATE_A, { reconnectConnectionId: ["a"] })).toBe(false);
  });

  it("saves a new connection and reports it through the status", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    const res = await callback(proxy.port, { code: "code-1", state: STATE_A });
    expect(res.status).toBe(200);
    expect(res.body).toContain("Authentication Successful");
    expect(exchange.calls).toEqual([
      expect.objectContaining({ provider: "google-ai-plan", code: "code-1", codeVerifier: VERIFIER, state: STATE_A }),
    ]);
    const status = modules.signIn.getGoogleAiPlanSessionStatus(STATE_A);
    expect(status).toMatchObject({ status: "done", email: "demo@example.com" });
    expect(await googleConnections()).toHaveLength(1);
  });

  it("rejects a cross-origin callback without exchanging", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    const res = await callback(proxy.port, { code: "c", state: STATE_A }, { Origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(exchange.calls).toHaveLength(0);
    expect(modules.signIn.getGoogleAiPlanSessionStatus(STATE_A).status).toBe("pending");
  });

  it("rejects an unknown state without exchanging", async () => {
    const proxy = await startProxy();
    const res = await callback(proxy.port, { code: "c", state: "unknown-state-0123456789" });
    expect(res.status).toBe(400);
    expect(exchange.calls).toHaveLength(0);
  });

  it("completes one concurrent callback only", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    let release;
    exchange.gate = new Promise((resolve) => (release = resolve));
    const first = callback(proxy.port, { code: "c", state: STATE_A });
    await vi.waitFor(() => expect(exchange.calls).toHaveLength(1));
    const second = await callback(proxy.port, { code: "c", state: STATE_A });
    expect(second.body).toContain("already being completed");
    release();
    await first;
    expect(exchange.calls).toHaveLength(1);
    expect(await googleConnections()).toHaveLength(1);
  });

  it("keeps the listener for a second pending sign-in", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    register(proxy, STATE_B);
    await callback(proxy.port, { code: "c", state: STATE_A });
    const second = await callback(proxy.port, { code: "c", state: STATE_B });
    expect(second.body).toContain("Authentication Successful");
    expect(exchange.calls.map((call) => call.state)).toEqual([STATE_A, STATE_B]);
  });

  it("marks the session failed with the exchange message", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    exchange.failure = "Google sign-in expired or was already used. Sign in again.";
    const res = await callback(proxy.port, { code: "c", state: STATE_A });
    expect(res.body).toContain("Authentication Failed");
    expect(modules.signIn.getGoogleAiPlanSessionStatus(STATE_A)).toMatchObject({
      status: "error",
      error: exchange.failure,
    });
    expect(await googleConnections()).toHaveLength(0);
  });

  it("fails the session when Google reports an error", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    await callback(proxy.port, { error: "access_denied", state: STATE_A });
    expect(exchange.calls).toHaveLength(0);
    expect(modules.signIn.getGoogleAiPlanSessionStatus(STATE_A).status).toBe("error");
  });
});

describe("Google AI plan reconnect", () => {
  const existing = () =>
    modules.models.createProviderConnection({
      provider: "google-ai-plan",
      authType: "oauth",
      name: "My Google plan",
      accessToken: "access-old",
      refreshToken: "refresh-old",
      email: "demo@example.com",
      isActive: false,
    });

  it("refreshes the target in place and keeps its name and disabled state", async () => {
    const target = await existing();
    const proxy = await startProxy();
    register(proxy, STATE_A, { reconnectConnectionId: target.id });
    await callback(proxy.port, { code: "c", state: STATE_A });
    const connections = await googleConnections();
    expect(connections).toHaveLength(1);
    expect(connections[0]).toMatchObject({
      id: target.id,
      name: "My Google plan",
      isActive: false,
      accessToken: "access-1",
    });
    expect(connections[0].providerSpecificData.reconnectEpoch).toEqual(expect.any(String));
  });

  it("fails and creates nothing when the target is missing", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A, { reconnectConnectionId: "missing-connection" });
    const res = await callback(proxy.port, { code: "c", state: STATE_A });
    expect(res.body).toContain("Authentication Failed");
    expect(await googleConnections()).toHaveLength(0);
  });

  it("fails and creates nothing when the target belongs to another provider", async () => {
    const other = await modules.models.createProviderConnection({
      provider: "chatgpt",
      authType: "oauth",
      name: "Other",
      accessToken: "a",
    });
    const proxy = await startProxy();
    register(proxy, STATE_A, { reconnectConnectionId: other.id });
    await callback(proxy.port, { code: "c", state: STATE_A });
    expect(await googleConnections()).toHaveLength(0);
    expect(modules.signIn.getGoogleAiPlanSessionStatus(STATE_A).status).toBe("error");
  });
});
