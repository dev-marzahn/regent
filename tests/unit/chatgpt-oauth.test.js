import fs from "node:fs";
import http from "node:http";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("next/server", () => ({
  NextResponse: {
    json: (body, init) => ({ status: init?.status || 200, body, json: async () => body }),
  },
}));

const jose = vi.hoisted(() => ({ actual: null, verify: null }));

vi.mock("jose", async (importOriginal) => {
  jose.actual = await importOriginal();
  return {
    ...jose.actual,
    createRemoteJWKSet: () => (header, token) => jose.verify(header, token),
  };
});

const ISSUER = "https://auth.openai.com";
const PLAN_SCOPE = "chatgpt.tokens.use.direct";
const CLIENT_ID = "oaiapp_issued1";
const VERIFIER = "v".repeat(43);
const NONCE = "n".repeat(43);

let tempDir;
let privateKey;
const originalDataDir = process.env.DATA_DIR;

beforeAll(async () => {
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "regent-chatgpt-"));
  process.env.DATA_DIR = tempDir;
  const pair = await (await import("jose")).generateKeyPair("RS256");
  privateKey = pair.privateKey;
  const publicJwk = { ...(await jose.actual.exportJWK(pair.publicKey)), kid: "k1", alg: "RS256" };
  jose.verify = jose.actual.createLocalJWKSet({ keys: [publicJwk] });
});

afterAll(() => {
  if (tempDir) fs.rmSync(tempDir, { recursive: true, force: true });
  if (originalDataDir === undefined) delete process.env.DATA_DIR;
  else process.env.DATA_DIR = originalDataDir;
});

let modules;
let tokenCalls;
let tokenGate;

async function signedIdToken({ aud = CLIENT_ID, nonce = NONCE, sub = "user-1", email = "demo@example.com" } = {}) {
  return new jose.actual.SignJWT({ nonce, email })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(ISSUER)
    .setAudience(aud)
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(privateKey);
}

function stubTokenEndpoint({ scope = `openid email ${PLAN_SCOPE}`, idToken, status = 200 } = {}) {
  tokenCalls = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, init) => {
      const form = new URLSearchParams(String(init.body));
      tokenCalls.push({ url: String(url), init, form });
      if (tokenGate) await tokenGate;
      if (status !== 200) return new Response(JSON.stringify({ error: "invalid_request" }), { status });
      const id_token = idToken === undefined ? await signedIdToken({ aud: form.get("client_id") }) : idToken;
      return new Response(
        JSON.stringify({
          access_token: "access-1",
          refresh_token: "refresh-1",
          expires_in: 3600,
          scope,
          ...(id_token ? { id_token } : {}),
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }),
  );
}

beforeEach(async () => {
  vi.resetModules();
  tokenGate = null;
  const db = await import("@/lib/db/index.js");
  await db.initDb();
  modules = {
    db,
    signIn: await import("../../src/lib/oauth/utils/chatgptSignIn.js"),
    providers: await import("../../src/lib/oauth/providers/index.js"),
    route: await import("../../src/app/api/oauth/[provider]/[action]/route.js"),
  };
});

afterEach(() => {
  modules.signIn.stopChatGptProxy();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

function callback(port, query, headers = {}) {
  return new Promise((resolve, reject) => {
    const req = http.request(
      { host: "127.0.0.1", port, path: `/auth/callback?${new URLSearchParams(query)}`, headers },
      (res) => {
        let body = "";
        res.on("data", (chunk) => (body += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body, location: res.headers.location }));
      },
    );
    req.on("error", reject);
    req.end();
  });
}

async function startProxy() {
  const proxy = await modules.signIn.startChatGptProxy({ port: 0 });
  expect(proxy.success).toBe(true);
  return proxy;
}

function register(proxy, state, extra = {}) {
  return modules.signIn.registerChatGptSession({
    state,
    codeVerifier: VERIFIER,
    redirectUri: proxy.callbackUrl,
    nonce: NONCE,
    ...extra,
  });
}

const STATE_A = "state-a-0123456789abcdef";
const STATE_B = "state-b-0123456789abcdef";

const params = (provider, action) => ({ params: Promise.resolve({ provider, action }) });
const get = (provider, action, query = "") =>
  modules.route.GET(new Request(`http://localhost/api/oauth/${provider}/${action}${query}`), params(provider, action));
const post = (provider, action, body) =>
  modules.route.POST(
    new Request(`http://localhost/api/oauth/${provider}/${action}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    params(provider, action),
  );

describe("ChatGPT identity and scope verification", () => {
  const exchange = (meta = {}) =>
    modules.providers.exchangeTokens("chatgpt", "code-1", "http://127.0.0.1:1456/auth/callback", VERIFIER, STATE_A, {
      clientId: CLIENT_ID,
      nonce: NONCE,
      ...meta,
    });

  it("sends the PKCE exchange to the token endpoint without following redirects", async () => {
    stubTokenEndpoint();
    await exchange();
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0].init.redirect).toBe("error");
    expect(Object.fromEntries(tokenCalls[0].form)).toMatchObject({
      grant_type: "authorization_code",
      client_id: CLIENT_ID,
      code: "code-1",
      code_verifier: VERIFIER,
    });
  });

  it("maps a verified identity and a granted plan scope into an active connection", async () => {
    stubTokenEndpoint();
    const tokens = await exchange();
    expect(tokens).toMatchObject({
      accessToken: "access-1",
      refreshToken: "refresh-1",
      email: "demo@example.com",
      isActive: true,
      lastError: null,
      providerSpecificData: { subject: "user-1", clientId: CLIENT_ID, issuer: ISSUER },
    });
  });

  it("rejects an identity token minted for another nonce", async () => {
    stubTokenEndpoint({ idToken: await signedIdToken({ nonce: "z".repeat(43) }) });
    await expect(exchange()).rejects.toThrow("identity validation failed");
  });

  it("rejects an identity token minted for another client", async () => {
    stubTokenEndpoint({ idToken: await signedIdToken({ aud: "oaiapp_other" }) });
    await expect(exchange()).rejects.toThrow();
  });

  it("rejects a sign-in without an identity token", async () => {
    stubTokenEndpoint({ idToken: "" });
    await expect(exchange()).rejects.toThrow("returned no identity token");
  });

  it("rejects a token response that was not signed by the issuer key", async () => {
    stubTokenEndpoint({ idToken: `${(await signedIdToken()).split(".").slice(0, 2).join(".")}.AAAA` });
    await expect(exchange()).rejects.toThrow();
  });

  it("refuses to exchange without an issued client id", async () => {
    stubTokenEndpoint();
    await expect(exchange({ clientId: "dynamic_agent_client" })).rejects.toThrow("did not return an issued client id");
    expect(tokenCalls).toHaveLength(0);
  });

  it("marks the connection unavailable when the plan scope was denied", async () => {
    stubTokenEndpoint({ scope: "openid email" });
    const tokens = await exchange();
    expect(tokens.isActive).toBe(false);
    expect(tokens.lastError).toMatch(/not authorized/);
  });

  it("reports an upstream failure by status only", async () => {
    stubTokenEndpoint({ status: 400 });
    const failure = await exchange().catch((error) => error);
    expect(failure.message).toContain("HTTP 400");
    expect(failure.message).not.toContain("invalid_request");
  });
});

describe("ChatGPT callback sessions", () => {
  it("registers only a session whose redirect is this listener's callback", async () => {
    const proxy = await startProxy();
    expect(register(proxy, STATE_A, { redirectUri: "https://evil.example/auth/callback" })).toBe(false);
    expect(register(proxy, STATE_A, { redirectUri: "http://127.0.0.1:9/auth/callback" })).toBe(false);
    expect(register(proxy, STATE_A)).toBe(true);
    expect(register(proxy, STATE_B, { redirectUri: proxy.callbackUrl.replace("127.0.0.1", "localhost") })).toBe(true);
  });

  it("registers nothing while no listener runs", () => {
    expect(
      modules.signIn.registerChatGptSession({
        state: STATE_A,
        codeVerifier: VERIFIER,
        redirectUri: "http://127.0.0.1:1456/auth/callback",
        nonce: NONCE,
      }),
    ).toBe(false);
  });

  it("rejects malformed state, verifier, nonce, client id and reconnect target", async () => {
    const proxy = await startProxy();
    expect(register(proxy, "bad state")).toBe(false);
    expect(register(proxy, STATE_A, { codeVerifier: "short" })).toBe(false);
    expect(register(proxy, STATE_A, { nonce: "x y" })).toBe(false);
    expect(register(proxy, STATE_A, { clientId: "dynamic_agent_client" })).toBe(false);
    expect(register(proxy, STATE_A, { reconnectConnectionId: ["a"] })).toBe(false);
  });

  it("does not remember a client id from a callback with an unknown state", async () => {
    stubTokenEndpoint();
    const proxy = await startProxy();
    const res = await callback(proxy.port, { code: "c", state: "unknown-state-0123456789", client_id: "oaiapp_evil" });
    expect(res.status).toBe(400);
    expect(modules.signIn.getChatGptClientId()).toBe("");
    expect(tokenCalls).toHaveLength(0);
  });

  it("does not remember a client id whose identity failed verification", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    stubTokenEndpoint({ idToken: await signedIdToken({ nonce: "z".repeat(43) }) });
    await callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID });
    expect(modules.signIn.getChatGptClientId()).toBe("");
    expect(modules.signIn.getChatGptSessionStatus(STATE_A).status).toBe("error");
  });

  it("rejects a cross-origin callback before touching the session", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    stubTokenEndpoint();
    const res = await callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID }, { Origin: "https://evil.example" });
    expect(res.status).toBe(403);
    expect(tokenCalls).toHaveLength(0);
    expect(modules.signIn.getChatGptSessionStatus(STATE_A).status).toBe("pending");
  });

  it("persists a verified sign-in and remembers the issued client id", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    stubTokenEndpoint();
    const res = await callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID });
    expect(res.status).toBe(200);
    const session = modules.signIn.getChatGptSessionStatus(STATE_A);
    expect(session.status).toBe("done");
    const saved = await modules.db.getProviderConnectionById(session.connectionId);
    expect(saved).toMatchObject({
      provider: "chatgpt",
      authType: "oauth",
      email: "demo@example.com",
      accessToken: "access-1",
      testStatus: "active",
      providerSpecificData: { clientId: CLIENT_ID, subject: "user-1" },
    });
    expect(modules.signIn.getChatGptClientId()).toBe(CLIENT_ID);
  });

  it("stores a denied plan scope as unavailable", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    stubTokenEndpoint({ scope: "openid email" });
    await callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID });
    const session = modules.signIn.getChatGptSessionStatus(STATE_A);
    const saved = await modules.db.getProviderConnectionById(session.connectionId);
    expect(saved.testStatus).toBe("unavailable");
    expect(saved.isActive).toBe(false);
  });

  it("keeps listening for another pending sign-in after the first completes", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    register(proxy, STATE_B);
    stubTokenEndpoint();
    expect((await callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID })).status).toBe(200);
    const second = await callback(proxy.port, { code: "c", state: STATE_B, client_id: CLIENT_ID });
    expect(second.status).toBe(200);
    expect(modules.signIn.getChatGptSessionStatus(STATE_B).status).toBe("done");
  });

  it("stops listening once no sign-in is pending", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    stubTokenEndpoint();
    await callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID });
    await expect(callback(proxy.port, { code: "c", state: STATE_A })).rejects.toThrow();
  });

  it("does not exchange a session that expired before its callback", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const proxy = await startProxy();
    register(proxy, STATE_A);
    vi.setSystemTime(Date.now() + 6 * 60 * 1000);
    stubTokenEndpoint();
    const res = await callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID });
    expect(res.status).toBe(400);
    expect(tokenCalls).toHaveLength(0);
    expect(modules.signIn.getChatGptSessionStatus(STATE_A)).toBeNull();
  });

  it("lets only one of two racing claims spend the code", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    let release;
    stubTokenEndpoint();
    tokenGate = new Promise((resolve) => (release = resolve));

    const viaCallback = callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID });
    await vi.waitFor(() => expect(tokenCalls).toHaveLength(1));
    await expect(
      modules.signIn.completeChatGptSignIn(STATE_A, { code: "c", clientId: CLIENT_ID }),
    ).rejects.toMatchObject({ name: "ChatGptSessionError" });
    release();
    expect((await viaCallback).status).toBe(200);
    expect(tokenCalls).toHaveLength(1);
  });

  it("retries an already-spent code with a fresh authorization once", async () => {
    const proxy = await startProxy();
    register(proxy, STATE_A);
    tokenCalls = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "invalid_grant" }), { status: 400 })),
    );
    const res = await callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID });
    expect(res.status).toBe(302);
    const target = new URL(res.location);
    expect(target.searchParams.get("state")).toBe(STATE_A);
    expect(target.searchParams.get("client_id")).toBe(CLIENT_ID);
    expect(modules.signIn.getChatGptSessionStatus(STATE_A).status).toBe("pending");
    const second = await callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID });
    expect(second.status).toBe(200);
    expect(modules.signIn.getChatGptSessionStatus(STATE_A).status).toBe("error");
  });
});

describe("ChatGPT reconnect", () => {
  async function seed(provider, extra = {}) {
    return modules.db.createProviderConnection({
      provider,
      authType: "oauth",
      name: "seeded",
      priority: 4,
      accessToken: "old-access",
      refreshToken: "old-refresh",
      providerSpecificData: { proxyPoolId: "pool-1" },
      ...extra,
    });
  }

  async function reconnect(target) {
    const proxy = await startProxy();
    register(proxy, STATE_A, { reconnectConnectionId: target });
    stubTokenEndpoint();
    await callback(proxy.port, { code: "c", state: STATE_A, client_id: CLIENT_ID });
    return modules.signIn.getChatGptSessionStatus(STATE_A);
  }

  it("refreshes the existing connection in place", async () => {
    const old = await seed("chatgpt");
    const before = (await modules.db.getProviderConnections({ provider: "chatgpt" })).length;
    const session = await reconnect(old.id);
    expect(session.status).toBe("done");
    expect(session.connectionId).toBe(old.id);
    expect(await modules.db.getProviderConnections({ provider: "chatgpt" })).toHaveLength(before);
    expect(await modules.db.getProviderConnectionById(old.id)).toMatchObject({
      name: "seeded",
      priority: 4,
      accessToken: "access-1",
      providerSpecificData: { proxyPoolId: "pool-1", clientId: CLIENT_ID },
    });
  });

  it("does not re-enable a connection the owner disabled", async () => {
    const old = await seed("chatgpt");
    await modules.db.updateProviderConnection(old.id, { isActive: false });
    await reconnect(old.id);
    expect((await modules.db.getProviderConnectionById(old.id)).isActive).toBe(false);
  });

  it("rejects a missing target instead of creating a new account", async () => {
    const before = (await modules.db.getProviderConnections({ provider: "chatgpt" })).length;
    const session = await reconnect("no-such-connection");
    expect(session.status).toBe("error");
    expect(await modules.db.getProviderConnections({ provider: "chatgpt" })).toHaveLength(before);
  });

  it("rejects a target that belongs to another provider", async () => {
    const other = await seed("claude");
    const session = await reconnect(other.id);
    expect(session.status).toBe("error");
    expect((await modules.db.getProviderConnectionById(other.id)).accessToken).toBe("old-access");
  });
});

describe("ChatGPT sign-in routes", () => {
  it("only authorizes issued ChatGPT client IDs", async () => {
    const invalid = await get("chatgpt", "authorize", "?clientId=dynamic_agent_client");
    expect(invalid.status).toBe(400);
    const valid = await get("chatgpt", "authorize", `?clientId=${CLIENT_ID}`);
    expect(new URL(valid.body.authUrl).searchParams.get("client_id")).toBe(CLIENT_ID);
  });

  it("starts the listener without accepting or echoing sign-in secrets from the URL", async () => {
    const query = `?state=${STATE_A}&code_verifier=${VERIFIER}&nonce=${NONCE}&redirect_uri=http://127.0.0.1:1456/auth/callback`;
    const res = await get("chatgpt", "start-proxy", query);
    expect(res.body.success).toBe(true);
    expect(JSON.stringify(res.body)).not.toContain(VERIFIER);
    expect(modules.signIn.getChatGptSessionStatus(STATE_A)).toBeNull();
  });

  it("registers a session from the request body only", async () => {
    const started = await get("chatgpt", "start-proxy");
    const accepted = await post("chatgpt", "register-session", {
      state: STATE_A,
      codeVerifier: VERIFIER,
      nonce: NONCE,
      redirectUri: started.body.callbackUrl,
    });
    expect(accepted.body).toEqual({ success: true });
    const rejected = await post("chatgpt", "register-session", {
      state: STATE_B,
      codeVerifier: VERIFIER,
      nonce: NONCE,
      redirectUri: "https://evil.example/auth/callback",
    });
    expect(rejected.body).toEqual({ success: false });
  });

  it("completes a pasted code once and does not remember an unverified client id", async () => {
    const started = await get("chatgpt", "start-proxy");
    await post("chatgpt", "register-session", {
      state: STATE_A,
      codeVerifier: VERIFIER,
      nonce: NONCE,
      redirectUri: started.body.callbackUrl,
    });
    stubTokenEndpoint({ idToken: await signedIdToken({ nonce: "z".repeat(43) }) });
    const failed = await post("chatgpt", "exchange", { code: "c", state: STATE_A, meta: { clientId: "oaiapp_evil" } });
    expect(failed.status).not.toBe(200);
    expect(modules.signIn.getChatGptClientId()).toBe("");
  });

  it("claims the session so a second pasted code cannot reuse it", async () => {
    const started = await get("chatgpt", "start-proxy");
    await post("chatgpt", "register-session", {
      state: STATE_A,
      codeVerifier: VERIFIER,
      nonce: NONCE,
      redirectUri: started.body.callbackUrl,
    });
    stubTokenEndpoint();
    const first = await post("chatgpt", "exchange", { code: "c", state: STATE_A, meta: { clientId: CLIENT_ID } });
    expect(first.status).toBe(200);
    expect(first.body.connection.email).toBe("demo@example.com");
    expect(modules.signIn.getChatGptClientId()).toBe(CLIENT_ID);
    const again = await post("chatgpt", "exchange", { code: "c", state: STATE_A, meta: { clientId: CLIENT_ID } });
    expect(again.body.success).toBe(true);
    expect(tokenCalls).toHaveLength(1);
  });

  it("answers a pasted code for an unknown or expired session with a restart message", async () => {
    stubTokenEndpoint();
    const res = await post("chatgpt", "exchange", { code: "c", state: "unknown-state-0123456789" });
    expect(res.status).toBe(400);
    expect(tokenCalls).toHaveLength(0);
  });

  it("refuses a manual exchange while the callback is spending the code", async () => {
    const started = await get("chatgpt", "start-proxy");
    await post("chatgpt", "register-session", {
      state: STATE_A,
      codeVerifier: VERIFIER,
      nonce: NONCE,
      redirectUri: started.body.callbackUrl,
    });
    let release;
    stubTokenEndpoint();
    tokenGate = new Promise((resolve) => (release = resolve));
    const port = new URL(started.body.callbackUrl).port;
    const viaCallback = callback(port, { code: "c", state: STATE_A, client_id: CLIENT_ID });
    await vi.waitFor(() => expect(tokenCalls).toHaveLength(1));
    const manual = await post("chatgpt", "exchange", { code: "c", state: STATE_A });
    expect(manual.status).toBe(409);
    release();
    await viaCallback;
    expect(tokenCalls).toHaveLength(1);
  });
});

describe("ChatGPT token refresh", () => {
  const credentials = (overrides = {}) => ({
    refreshToken: "refresh-1",
    accessToken: "access-old",
    expiresAt: new Date(Date.now() - 1000).toISOString(),
    providerSpecificData: { clientId: CLIENT_ID },
    ...overrides,
  });
  const refresh = async (creds) => {
    const { refreshChatgptToken } = await import("../../open-sse/services/tokenRefresh/providers.js");
    return refreshChatgptToken(creds);
  };

  it("refuses to refresh without the issued client id", async () => {
    stubTokenEndpoint();
    const result = await refresh(credentials({ providerSpecificData: { clientId: "dynamic_agent_client" } }));
    expect(result).toMatchObject({ error: "unrecoverable_refresh_error", code: "invalid_client" });
    expect(tokenCalls).toHaveLength(0);
  });

  it("posts the refresh grant to the token endpoint without following redirects", async () => {
    stubTokenEndpoint();
    const result = await refresh(credentials());
    expect(tokenCalls).toHaveLength(1);
    expect(tokenCalls[0].init.redirect).toBe("error");
    expect(Object.fromEntries(tokenCalls[0].form)).toMatchObject({
      grant_type: "refresh_token",
      client_id: CLIENT_ID,
      refresh_token: "refresh-1",
    });
    expect(result.accessToken).toBe("access-1");
    expect(result.providerSpecificData.clientId).toBe(CLIENT_ID);
  });

  it("keeps the current token while the server asks to wait", async () => {
    stubTokenEndpoint();
    const result = await refresh(
      credentials({
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
        providerSpecificData: { clientId: CLIENT_ID, earliestRefreshAt: Date.now() / 1000 + 600 },
      }),
    );
    expect(result.accessToken).toBe("access-old");
    expect(tokenCalls).toHaveLength(0);
  });

  it("classifies a revoked refresh token as unrecoverable", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "refresh_token_reused" }), { status: 400 })),
    );
    expect(await refresh(credentials())).toMatchObject({
      error: "unrecoverable_refresh_error",
      code: "refresh_token_reused",
    });
  });
});
