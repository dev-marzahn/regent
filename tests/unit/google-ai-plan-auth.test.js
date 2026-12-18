import { createHash } from "node:crypto";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const TOKEN_URL = "https://oauth2.googleapis.com/token";
const QUOTA_SCOPE = "https://www.googleapis.com/auth/generative-language.peruserquota";
const CLIENT_ID = "680186431664-n77kagmc2shlutibutg718vdv027dpl1.apps.googleusercontent.com";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: fetchMock }));

async function load() {
  vi.resetModules();
  const auth = await import("../../open-sse/services/googleAiPlanAuth.js");
  const dpop = await import("../../open-sse/utils/dpop.js");
  const { GoogleAiPlanExecutor } = await import("../../open-sse/executors/google-ai-plan.js");
  const { refreshTokenByProvider } = await import("../../open-sse/services/tokenRefresh.js");
  const provider = (await import("../../src/lib/oauth/providers/google-ai-plan.js")).default;
  const { generateCodeChallenge } = await import("../../src/lib/oauth/utils/pkce.js");
  vi.stubGlobal("fetch", fetchMock);
  return {
    auth,
    dpop,
    GoogleAiPlanExecutor,
    refreshTokenByProvider,
    provider,
    generateCodeChallenge,
  };
}

const newLog = () => ({ warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() });

const tokenReply = (body, { status = 200, headers = {} } = {}) =>
  new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });

const okTokens = (extra = {}) => ({ access_token: "access-1", expires_in: 3599, ...extra });

const decode = (part) => JSON.parse(Buffer.from(part, "base64url").toString("utf8"));

async function inspectProof(proof) {
  const [header, payload, signature] = proof.split(".");
  const parsedHeader = decode(header);
  const key = await crypto.subtle.importKey(
    "jwk",
    parsedHeader.jwk,
    { name: "ECDSA", namedCurve: "P-256" },
    false,
    ["verify"],
  );
  const valid = await crypto.subtle.verify(
    { name: "ECDSA", hash: "SHA-256" },
    key,
    Buffer.from(signature, "base64url"),
    new TextEncoder().encode(`${header}.${payload}`),
  );
  return { header: parsedHeader, claims: decode(payload), valid };
}

const callProof = (index = 0) => inspectProof(fetchMock.mock.calls[index][1].headers.DPoP);
const callForm = (index = 0) => new URLSearchParams(fetchMock.mock.calls[index][1].body);
const nowS = () => Math.floor(Date.now() / 1000);

let refreshSeq = 0;
const freshRefreshToken = () => `refresh-${++refreshSeq}`;

beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal("fetch", fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe("refreshGoogleAiPlanToken", () => {
  it("returns null without a refresh token", async () => {
    const { auth } = await load();
    expect(await auth.refreshGoogleAiPlanToken({}, newLog())).toBeNull();
    expect(await auth.refreshGoogleAiPlanToken(undefined)).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each([
    ["no key", {}],
    ["a public-only key", { dpopJwk: { kty: "EC", crv: "P-256", x: "x", y: "y" } }],
    ["a wrong key type", { dpopJwk: { kty: "RSA", crv: "P-256", x: "x", y: "y", d: "d" } }],
  ])("asks for a new sign-in with %s", async (_name, providerSpecificData) => {
    const { auth } = await load();
    const log = newLog();
    const result = await auth.refreshGoogleAiPlanToken(
      { refreshToken: freshRefreshToken(), providerSpecificData },
      log,
    );
    expect(result).toEqual({ error: "unrecoverable_refresh_error" });
    expect(log.warn).toHaveBeenCalledWith(
      "TOKEN_REFRESH",
      expect.stringContaining("sign in again"),
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("asks for a new sign-in when the connection has no provider data and no logger", async () => {
    const { auth } = await load();
    expect(await auth.refreshGoogleAiPlanToken({ refreshToken: freshRefreshToken() })).toEqual({
      error: "unrecoverable_refresh_error",
    });
  });

  it("sends a signed DPoP refresh request and returns the new tokens", async () => {
    const { auth, dpop } = await load();
    const key = await dpop.generateDpopKey();
    const refreshToken = freshRefreshToken();
    fetchMock.mockResolvedValue(
      tokenReply(okTokens({ refresh_token: "rotated", scope: "openid email" }), {
        headers: { "dpop-nonce": "server-nonce" },
      }),
    );

    const result = await auth.refreshGoogleAiPlanToken(
      { refreshToken, providerSpecificData: { dpopJwk: key } },
      newLog(),
    );

    expect(result).toEqual({
      accessToken: "access-1",
      refreshToken: "rotated",
      expiresIn: 3599,
      providerSpecificData: { dpopNonce: "server-nonce", scope: "openid email" },
    });

    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe(TOKEN_URL);
    expect(init).toMatchObject({
      method: "POST",
      redirect: "error",
      headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json" },
    });
    expect(init.signal).toBeInstanceOf(AbortSignal);
    const form = callForm();
    expect(form.get("grant_type")).toBe("refresh_token");
    expect(form.get("refresh_token")).toBe(refreshToken);
    expect(form.get("client_id")).toBe(CLIENT_ID);
    expect(form.get("client_secret")).toMatch(/^GOCSPX-/);

    const { header, claims, valid } = await callProof();
    expect(valid).toBe(true);
    expect(header).toMatchObject({
      typ: "dpop+jwt",
      alg: "ES256",
      jwk: { kty: "EC", crv: "P-256", x: key.x, y: key.y },
    });
    expect(header.jwk).not.toHaveProperty("d");
    expect(init.headers.DPoP).not.toContain(key.d);
    expect(claims).toMatchObject({ htm: "POST", htu: TOKEN_URL });
    expect(claims.jti.length).toBeGreaterThan(20);
    expect(Math.abs(claims.iat - nowS())).toBeLessThanOrEqual(5);
    expect(claims).not.toHaveProperty("nonce");
  });

  it("keeps the current refresh token and leaves optional data out", async () => {
    const { auth, dpop } = await load();
    const refreshToken = freshRefreshToken();
    fetchMock.mockResolvedValue(tokenReply(okTokens()));
    const result = await auth.refreshGoogleAiPlanToken({
      refreshToken,
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
    });
    expect(result).toEqual({
      accessToken: "access-1",
      refreshToken,
      expiresIn: 3599,
      providerSpecificData: {},
    });
  });

  it("sends the stored nonce and keeps it when the server sends none", async () => {
    const { auth, dpop } = await load();
    fetchMock.mockResolvedValue(tokenReply(okTokens()));
    const result = await auth.refreshGoogleAiPlanToken({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey(), dpopNonce: "stored" },
    });
    expect((await callProof()).claims.nonce).toBe("stored");
    expect(result.providerSpecificData.dpopNonce).toBe("stored");
  });

  it("retries once with the nonce the server demands", async () => {
    const { auth, dpop } = await load();
    fetchMock
      .mockResolvedValueOnce(
        tokenReply(
          { error: "use_dpop_nonce" },
          { status: 400, headers: { "dpop-nonce": "fresh" } },
        ),
      )
      .mockResolvedValueOnce(tokenReply(okTokens()));
    const result = await auth.refreshGoogleAiPlanToken({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
    });

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect((await callProof(0)).claims).not.toHaveProperty("nonce");
    const retry = await callProof(1);
    expect(retry.valid).toBe(true);
    expect(retry.claims.nonce).toBe("fresh");
    expect(result.providerSpecificData.dpopNonce).toBe("fresh");
  });

  it("gives up when the server demands a nonce twice", async () => {
    const { auth, dpop } = await load();
    const log = newLog();
    let n = 0;
    fetchMock.mockImplementation(async () =>
      tokenReply(
        { error: "use_dpop_nonce" },
        { status: 400, headers: { "dpop-nonce": `nonce-${++n}` } },
      ),
    );
    const result = await auth.refreshGoogleAiPlanToken(
      {
        refreshToken: freshRefreshToken(),
        providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
      },
      log,
    );
    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(log.error).toHaveBeenCalledWith(
      "TOKEN_REFRESH",
      "google-ai-plan refresh failed (400 use_dpop_nonce)",
    );
  });

  it("does not retry when the demanded nonce is the one already sent", async () => {
    const { auth, dpop } = await load();
    fetchMock.mockResolvedValue(
      tokenReply({ error: "use_dpop_nonce" }, { status: 400, headers: { "dpop-nonce": "same" } }),
    );
    const result = await auth.refreshGoogleAiPlanToken({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey(), dpopNonce: "same" },
    });
    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("does not retry a nonce demand that carries no nonce", async () => {
    const { auth, dpop } = await load();
    fetchMock.mockResolvedValue(tokenReply({ error: "use_dpop_nonce" }, { status: 400 }));
    const result = await auth.refreshGoogleAiPlanToken({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
    });
    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it("corrects its clock from the server date and remembers the offset", async () => {
    const { auth, dpop } = await load();
    const key = await dpop.generateDpopKey();
    const skewMs = 3_600_000;
    fetchMock
      .mockResolvedValueOnce(
        tokenReply(
          { error: "invalid_dpop_proof" },
          { status: 400, headers: { date: new Date(Date.now() + skewMs).toUTCString() } },
        ),
      )
      .mockResolvedValueOnce(tokenReply(okTokens()))
      .mockResolvedValueOnce(tokenReply(okTokens()));

    const first = await auth.refreshGoogleAiPlanToken({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: key },
    });
    expect(first.accessToken).toBe("access-1");
    expect(Math.abs((await callProof(0)).claims.iat - nowS())).toBeLessThanOrEqual(5);
    expect(Math.abs((await callProof(1)).claims.iat - (nowS() + 3600))).toBeLessThanOrEqual(5);

    await auth.refreshGoogleAiPlanToken({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: key },
    });
    expect(Math.abs((await callProof(2)).claims.iat - (nowS() + 3600))).toBeLessThanOrEqual(5);
  });

  it("corrects its clock only once", async () => {
    const { auth, dpop } = await load();
    fetchMock.mockImplementation(async () =>
      tokenReply(
        { error: "invalid_dpop_proof" },
        { status: 400, headers: { date: new Date().toUTCString() } },
      ),
    );
    const result = await auth.refreshGoogleAiPlanToken({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
    });
    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it.each([
    ["without a date header", {}],
    ["with an unreadable date header", { date: "yesterday-ish" }],
  ])("does not retry an invalid proof %s", async (_name, headers) => {
    const { auth, dpop } = await load();
    fetchMock.mockResolvedValue(
      tokenReply({ error: "invalid_dpop_proof" }, { status: 400, headers }),
    );
    const result = await auth.refreshGoogleAiPlanToken({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
    });
    expect(result).toBeNull();
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each(["invalid_grant", "unauthorized_client"])(
    "reports a dead grant for %s",
    async (error) => {
      const { auth, dpop } = await load();
      const log = newLog();
      fetchMock.mockResolvedValue(
        tokenReply({ error, error_description: "Token has been revoked." }, { status: 400 }),
      );
      const result = await auth.refreshGoogleAiPlanToken(
        {
          refreshToken: freshRefreshToken(),
          providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
        },
        log,
      );
      expect(result).toEqual({ error: "invalid_grant" });
      expect(log.warn).toHaveBeenCalledWith(
        "TOKEN_REFRESH",
        `google-ai-plan grant ended (${error}); sign in again`,
      );
    },
  );

  it.each([
    ["a server error with a plain body", 500, "upstream exploded", "500 "],
    [
      "an unknown OAuth error",
      400,
      JSON.stringify({ error: "invalid_request" }),
      "400 invalid_request",
    ],
    ["a non-string error field", 400, JSON.stringify({ error: { code: 1 } }), "400 "],
  ])("returns null for %s", async (_name, status, body, logged) => {
    const { auth, dpop } = await load();
    const log = newLog();
    fetchMock.mockResolvedValue(new Response(body, { status }));
    const result = await auth.refreshGoogleAiPlanToken(
      {
        refreshToken: freshRefreshToken(),
        providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
      },
      log,
    );
    expect(result).toBeNull();
    expect(log.error).toHaveBeenCalledWith(
      "TOKEN_REFRESH",
      `google-ai-plan refresh failed (${logged})`,
    );
  });

  it.each([
    ["no expiry", { access_token: "a" }],
    ["a zero expiry", { access_token: "a", expires_in: 0 }],
    ["a string expiry", { access_token: "a", expires_in: "3600" }],
    ["an empty access token", { access_token: "", expires_in: 3600 }],
    ["a numeric access token", { access_token: 5, expires_in: 3600 }],
    ["a null body", null],
  ])("rejects a successful reply with %s", async (_name, body) => {
    const { auth, dpop } = await load();
    fetchMock.mockResolvedValue(tokenReply(body));
    const result = await auth.refreshGoogleAiPlanToken({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
    });
    expect(result).toBeNull();
  });

  it("returns null and logs when the request fails", async () => {
    const { auth, dpop } = await load();
    const log = newLog();
    fetchMock.mockRejectedValue(new Error("socket hang up"));
    const result = await auth.refreshGoogleAiPlanToken(
      {
        refreshToken: freshRefreshToken(),
        providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
      },
      log,
    );
    expect(result).toBeNull();
    expect(log.error).toHaveBeenCalledWith(
      "TOKEN_REFRESH",
      "google-ai-plan refresh network error: socket hang up",
    );
  });

  it("logs a thrown value that is not an error", async () => {
    const { auth, dpop } = await load();
    const log = newLog();
    fetchMock.mockRejectedValue("plain failure");
    await auth.refreshGoogleAiPlanToken(
      {
        refreshToken: freshRefreshToken(),
        providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
      },
      log,
    );
    expect(log.error).toHaveBeenCalledWith(
      "TOKEN_REFRESH",
      "google-ai-plan refresh network error: plain failure",
    );
  });

  it("tolerates an unreadable reply body", async () => {
    const { auth, dpop } = await load();
    const broken = new Response(
      new ReadableStream({
        start(controller) {
          controller.error(new Error("body lost"));
        },
      }),
      { status: 502 },
    );
    fetchMock.mockResolvedValue(broken);
    const result = await auth.refreshGoogleAiPlanToken({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
    });
    expect(result).toBeNull();
  });

  it("shares one request between concurrent refreshes of the same token", async () => {
    const { auth, dpop } = await load();
    const credentials = {
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
    };
    fetchMock.mockImplementation(async () => tokenReply(okTokens()));
    const log = newLog();
    const [a, b] = await Promise.all([
      auth.refreshGoogleAiPlanToken(credentials, log),
      auth.refreshGoogleAiPlanToken(credentials, log),
    ]);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(a).toEqual(b);
    const again = await auth.refreshGoogleAiPlanToken(credentials, log);
    expect(fetchMock).toHaveBeenCalledOnce();
    expect(again).toEqual(a);
  });

  it("refreshes different tokens separately", async () => {
    const { auth, dpop } = await load();
    const key = await dpop.generateDpopKey();
    fetchMock.mockImplementation(async () => tokenReply(okTokens()));
    await Promise.all([
      auth.refreshGoogleAiPlanToken({
        refreshToken: freshRefreshToken(),
        providerSpecificData: { dpopJwk: key },
      }),
      auth.refreshGoogleAiPlanToken({
        refreshToken: freshRefreshToken(),
        providerSpecificData: { dpopJwk: key },
      }),
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("is the refresh handler for the provider", async () => {
    const { refreshTokenByProvider, dpop } = await load();
    fetchMock.mockResolvedValue(tokenReply(okTokens()));
    const result = await refreshTokenByProvider("google-ai-plan", {
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
    });
    expect(result.accessToken).toBe("access-1");
    expect(fetchMock.mock.calls[0][0]).toBe(TOKEN_URL);
  });
});

describe("GoogleAiPlanExecutor.refreshCredentials", () => {
  it("keeps the connection's data next to the refreshed values", async () => {
    const { GoogleAiPlanExecutor, dpop } = await load();
    const dpopJwk = await dpop.generateDpopKey();
    fetchMock.mockResolvedValue(
      tokenReply(okTokens({ scope: "openid" }), { headers: { "dpop-nonce": "n2" } }),
    );

    const result = await new GoogleAiPlanExecutor().refreshCredentials({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk, sub: "sub-1", dpopNonce: "n1" },
    });

    expect(result.accessToken).toBe("access-1");
    expect(result.providerSpecificData).toEqual({
      dpopJwk,
      sub: "sub-1",
      dpopNonce: "n2",
      scope: "openid",
    });
  });

  it.each([
    ["no result", null],
    ["a dead grant", { error: "invalid_grant" }],
  ])("passes %s through", async (_name, outcome) => {
    const { GoogleAiPlanExecutor, dpop } = await load();
    fetchMock.mockResolvedValue(
      outcome
        ? tokenReply({ error: outcome.error }, { status: 400 })
        : tokenReply({}, { status: 500 }),
    );
    const result = await new GoogleAiPlanExecutor().refreshCredentials({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk: await dpop.generateDpopKey() },
    });
    expect(result).toEqual(outcome);
  });

  it("starts from empty provider data when the refresh produced new data only", async () => {
    const { GoogleAiPlanExecutor, dpop } = await load();
    const dpopJwk = await dpop.generateDpopKey();
    fetchMock.mockResolvedValue(tokenReply(okTokens()));
    const result = await new GoogleAiPlanExecutor().refreshCredentials({
      refreshToken: freshRefreshToken(),
      providerSpecificData: { dpopJwk },
    });
    expect(result.providerSpecificData).toEqual({ dpopJwk });
  });
});

describe("exchangeGoogleAiPlanCode", () => {
  const exchange = async (overrides = {}) => {
    const loaded = await load();
    const key = await loaded.dpop.generateDpopKey();
    const promise = loaded.auth.exchangeGoogleAiPlanCode({
      code: "auth-code",
      codeVerifier: "verifier-1",
      redirectUri: "http://localhost:1455/callback",
      key,
      ...overrides,
    });
    return { loaded, key, promise };
  };

  it("posts the authorization code with a proof bound to it", async () => {
    fetchMock.mockResolvedValue(tokenReply(okTokens({ refresh_token: "r", id_token: "i" })));
    const { key, promise } = await exchange();
    expect(await promise).toEqual(okTokens({ refresh_token: "r", id_token: "i" }));

    const form = callForm();
    expect(Object.fromEntries(form)).toMatchObject({
      grant_type: "authorization_code",
      code: "auth-code",
      code_verifier: "verifier-1",
      redirect_uri: "http://localhost:1455/callback",
      client_id: CLIENT_ID,
    });
    const { header, claims, valid } = await callProof();
    expect(valid).toBe(true);
    expect(header.jwk).toEqual({ kty: "EC", crv: "P-256", x: key.x, y: key.y });
    expect(claims.jti).toBe(createHash("sha256").update("auth-code").digest("base64url"));
    expect(claims).toMatchObject({ htm: "POST", htu: TOKEN_URL });
  });

  it.each([
    ["the error code", { error: "invalid_grant" }, "Google sign-in failed (400 invalid_grant)"],
    ["a generic reason", {}, "Google sign-in failed (400 invalid token response)"],
    [
      "a generic reason for an error code that is not a plain identifier",
      { error: "bad code: SECRET-MARKER" },
      "Google sign-in failed (400 invalid token response)",
    ],
  ])("fails with %s", async (_name, body, message) => {
    fetchMock.mockResolvedValue(tokenReply(body, { status: 400 }));
    const { promise } = await exchange();
    await expect(promise).rejects.toThrow(message);
  });

  it("keeps the upstream error description out of the failure", async () => {
    fetchMock.mockResolvedValue(
      tokenReply(
        { error: "invalid_grant", error_description: "echoed code SECRET-MARKER" },
        { status: 400 },
      ),
    );
    const { promise } = await exchange();
    const failure = await promise.catch((error) => error);
    expect(failure.message).toBe("Google sign-in failed (400 invalid_grant)");
    expect(failure.message).not.toContain("SECRET-MARKER");
  });

  it("fails when a successful reply is not a token response", async () => {
    fetchMock.mockResolvedValue(tokenReply({ access_token: "a" }));
    const { promise } = await exchange();
    await expect(promise).rejects.toThrow("Google sign-in failed (200 invalid token response)");
  });
});

describe("google-ai-plan OAuth provider", () => {
  const REDIRECT = "http://localhost:1455/callback";
  const VERIFIER = "verifier-for-tests-0123456789abcdef";
  const SUB = "1234567890";
  const STATE = "state-1";

  const nonceFor = ({ provider, generateCodeChallenge }) =>
    new URL(
      provider.buildAuthUrl(provider.config, REDIRECT, STATE, generateCodeChallenge(VERIFIER)),
    ).searchParams.get("nonce");

  const idToken = (claims) => {
    const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
    return `${encode({ alg: "RS256" })}.${encode(claims)}.signature`;
  };

  const goodClaims = (nonce, extra = {}) => ({
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    exp: nowS() + 3600,
    nonce,
    sub: SUB,
    email: "demo@example.com",
    ...extra,
  });

  const grant = (nonce, extra = {}, claims = {}) =>
    tokenReply({
      access_token: "access-0",
      expires_in: 3599,
      refresh_token: "refresh-0",
      scope: `openid email ${QUOTA_SCOPE}`,
      id_token: idToken(goodClaims(nonce, claims)),
      refresh_token_expires_in: 604800,
      ...extra,
    });

  const refreshed = () =>
    tokenReply(
      { access_token: "access-1", refresh_token: "refresh-1", expires_in: 3500 },
      { headers: { "dpop-nonce": "nonce-after-refresh" } },
    );

  const authUrl = ({ provider }, state = STATE, meta) =>
    new URL(provider.buildAuthUrl(provider.config, REDIRECT, state, "challenge-1", meta));

  it("builds a PKCE URL with a fresh random nonce per sign-in", async () => {
    const loaded = await load();
    const url = authUrl(loaded);
    expect(`${url.origin}${url.pathname}`).toBe("https://accounts.google.com/o/oauth2/v2/auth");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({
      client_id: CLIENT_ID,
      redirect_uri: REDIRECT,
      response_type: "code",
      scope: `openid email profile ${QUOTA_SCOPE}`,
      access_type: "offline",
      code_challenge: "challenge-1",
      code_challenge_method: "S256",
      state: STATE,
    });
    expect(url.searchParams.has("prompt")).toBe(false);
    expect(url.searchParams.has("login_hint")).toBe(false);
    const nonce = url.searchParams.get("nonce");
    expect(nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(nonce).not.toBe("challenge-1");
    expect(authUrl(loaded, "state-2").searchParams.get("nonce")).not.toBe(nonce);
  });

  it("asks for consent when the caller forces it", async () => {
    const loaded = await load();
    expect(authUrl(loaded, STATE, { forceConsent: "1" }).searchParams.get("prompt")).toBe("consent");
    expect(authUrl(loaded, STATE, { forceConsent: true }).searchParams.get("prompt")).toBe("consent");
    expect(authUrl(loaded, STATE, { forceConsent: "0" }).searchParams.has("prompt")).toBe(false);
  });

  it("asks the same account for consent again after a grant without a refresh token", async () => {
    const loaded = await load();
    fetchMock.mockResolvedValueOnce(grant(nonceFor(loaded), { refresh_token: undefined }));
    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, STATE),
    ).rejects.toThrow("didn't return a refresh token");
    const retry = authUrl(loaded, "state-2", { retryState: STATE });
    expect(retry.searchParams.get("prompt")).toBe("consent");
    expect(retry.searchParams.get("login_hint")).toBe("demo@example.com");
  });

  it("keeps the consent retry away from an unrelated sign-in", async () => {
    const loaded = await load();
    fetchMock.mockResolvedValueOnce(grant(nonceFor(loaded), { refresh_token: undefined }));
    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, STATE),
    ).rejects.toThrow("didn't return a refresh token");

    const unrelated = authUrl(loaded, "state-other");
    expect(unrelated.searchParams.has("prompt")).toBe(false);
    expect(unrelated.searchParams.has("login_hint")).toBe(false);
    const wrongRetry = authUrl(loaded, "state-wrong", { retryState: "state-never-failed" });
    expect(wrongRetry.searchParams.has("prompt")).toBe(false);
  });

  it("applies the consent retry to one sign-in only", async () => {
    const loaded = await load();
    fetchMock.mockResolvedValueOnce(grant(nonceFor(loaded), { refresh_token: undefined }));
    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, STATE),
    ).rejects.toThrow("didn't return a refresh token");

    expect(authUrl(loaded, "state-2", { retryState: STATE }).searchParams.get("prompt")).toBe("consent");
    expect(authUrl(loaded, "state-3", { retryState: STATE }).searchParams.has("prompt")).toBe(false);
  });

  it("rejects an unknown sign-in state without trusting a derived nonce", async () => {
    const loaded = await load();
    const derivedNonce = createHash("sha256")
      .update(`nonce:${loaded.generateCodeChallenge(VERIFIER)}`)
      .digest("base64url");
    fetchMock.mockResolvedValueOnce(grant(derivedNonce)).mockResolvedValueOnce(refreshed());

    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, "state-never-issued"),
    ).rejects.toThrow("Google sign-in expired or was already used. Sign in again.");
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("rejects a sign-in whose state has expired", async () => {
    vi.useFakeTimers();
    try {
      const loaded = await load();
      const nonce = nonceFor(loaded);
      vi.advanceTimersByTime(11 * 60 * 1000);
      fetchMock.mockResolvedValueOnce(grant(nonce)).mockResolvedValueOnce(refreshed());

      await expect(
        loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, STATE),
      ).rejects.toThrow("Google sign-in expired or was already used. Sign in again.");
      expect(fetchMock).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rejects a nonce that belongs to another sign-in state", async () => {
    const loaded = await load();
    const nonce = nonceFor(loaded);
    fetchMock.mockResolvedValueOnce(grant(nonce));
    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, "state-2"),
    ).rejects.toThrow("Google sign-in expired or was already used. Sign in again.");
  });

  it("rejects a nonce that was already used", async () => {
    const loaded = await load();
    const nonce = nonceFor(loaded);
    fetchMock.mockResolvedValueOnce(grant(nonce)).mockResolvedValueOnce(refreshed());
    await loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, STATE);
    fetchMock.mockResolvedValueOnce(grant(nonce));
    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-2", REDIRECT, VERIFIER, STATE),
    ).rejects.toThrow("Google sign-in expired or was already used. Sign in again.");
  });

  it("completes the sign-in: exchanges, verifies the identity and proves the key with a refresh", async () => {
    const loaded = await load();
    fetchMock.mockResolvedValueOnce(grant(nonceFor(loaded))).mockResolvedValueOnce(refreshed());

    const tokens = await loaded.provider.exchangeToken(
      loaded.provider.config,
      "code-1",
      REDIRECT,
      VERIFIER,
      STATE,
    );

    expect(tokens).toMatchObject({
      access_token: "access-1",
      refresh_token: "refresh-1",
      expires_in: 3500,
      scope: `openid email ${QUOTA_SCOPE}`,
      email: "demo@example.com",
      sub: SUB,
      dpopNonce: "nonce-after-refresh",
    });
    expect(loaded.dpop.isDpopPrivateJwk(tokens.dpopJwk)).toBe(true);
    expect(Date.parse(tokens.refreshExpiresAt) - Date.now()).toBeGreaterThan(604_000_000);
    expect(Date.parse(tokens.refreshExpiresAt) - Date.now()).toBeLessThanOrEqual(604_800_000);

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(callForm(0).get("grant_type")).toBe("authorization_code");
    expect(callForm(0).get("code_verifier")).toBe(VERIFIER);
    expect(callForm(1).get("grant_type")).toBe("refresh_token");
    expect(callForm(1).get("refresh_token")).toBe("refresh-0");
    const exchangeProof = await callProof(0);
    const refreshProof = await callProof(1);
    expect(exchangeProof.valid && refreshProof.valid).toBe(true);
    expect(exchangeProof.header.jwk).toEqual(refreshProof.header.jwk);
    expect(refreshProof.header.jwk).toEqual({
      kty: "EC",
      crv: "P-256",
      x: tokens.dpopJwk.x,
      y: tokens.dpopJwk.y,
    });
  });

  it("maps the exchanged tokens into a connection", async () => {
    const { provider } = await load();
    const dpopJwk = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" };
    expect(
      provider.mapTokens({
        access_token: "a",
        refresh_token: "r",
        expires_in: 10,
        scope: "s",
        email: "demo@example.com",
        sub: SUB,
        dpopJwk,
        dpopNonce: "n",
        refreshExpiresAt: "2026-06-08T00:00:00.000Z",
      }),
    ).toEqual({
      accessToken: "a",
      refreshToken: "r",
      expiresIn: 10,
      scope: "s",
      email: "demo@example.com",
      providerSpecificData: {
        sub: SUB,
        dpopJwk,
        dpopNonce: "n",
        refreshExpiresAt: "2026-06-08T00:00:00.000Z",
      },
    });
    expect(
      provider.mapTokens({ access_token: "a", sub: SUB, dpopJwk }).providerSpecificData,
    ).toEqual({
      sub: SUB,
      dpopJwk,
    });
  });

  it("accepts the bare issuer, a missing email and no refresh expiry", async () => {
    const loaded = await load();
    fetchMock
      .mockResolvedValueOnce(
        grant(
          nonceFor(loaded),
          { refresh_token_expires_in: undefined },
          { iss: "accounts.google.com", email: undefined },
        ),
      )
      .mockResolvedValueOnce(tokenReply(okTokens()));
    const tokens = await loaded.provider.exchangeToken(
      loaded.provider.config,
      "code-1",
      REDIRECT,
      VERIFIER,
      STATE,
    );
    expect(tokens).toMatchObject({
      email: null,
      refreshExpiresAt: null,
      dpopNonce: null,
      refresh_token: "refresh-0",
    });
  });

  it("accepts an id token that expired within the clock skew", async () => {
    const loaded = await load();
    fetchMock
      .mockResolvedValueOnce(grant(nonceFor(loaded), {}, { exp: nowS() - 30 }))
      .mockResolvedValueOnce(tokenReply(okTokens()));
    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, STATE),
    ).resolves.toMatchObject({ sub: SUB });
  });

  it.each([
    ["no refresh token", { refresh_token: undefined }, {}, "didn't return a refresh token"],
    ["no id token", { id_token: undefined }, {}, "didn't return the expected tokens"],
    ["no scope", { scope: undefined }, {}, "didn't grant access to your Google AI plan"],
    [
      "a scope without the quota scope",
      { scope: "openid email" },
      {},
      "didn't grant access to your Google AI plan",
    ],
    [
      "a quota scope that only looks similar",
      { scope: `${QUOTA_SCOPE}.readonly` },
      {},
      "didn't grant access",
    ],
  ])("rejects a grant with %s", async (_name, extra, _claims, message) => {
    const loaded = await load();
    fetchMock.mockResolvedValueOnce(grant(nonceFor(loaded), extra));
    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, STATE),
    ).rejects.toThrow(message);
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ["another issuer", { iss: "https://evil.example" }],
    ["another audience", { aud: "someone-else.apps.googleusercontent.com" }],
    ["a replayed nonce", { nonce: "nonce-from-another-flow" }],
    ["a missing nonce", { nonce: undefined }],
    ["an expired token", { exp: nowS() - 3600 }],
    ["a non-numeric expiry", { exp: "soon" }],
    ["no subject", { sub: undefined }],
    ["an empty subject", { sub: "" }],
    ["a numeric subject", { sub: 42 }],
  ])("rejects an id token with %s", async (_name, claims) => {
    const loaded = await load();
    fetchMock.mockResolvedValueOnce(grant(nonceFor(loaded), {}, claims));
    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, STATE),
    ).rejects.toThrow("Google returned an unexpected identity. Sign in again.");
    expect(fetchMock).toHaveBeenCalledOnce();
  });

  it.each([
    ["not a JWT", "garbage"],
    ["a payload that is not JSON", "a.bm90IGpzb24.c"],
    ["a payload of null", `a.${Buffer.from("null").toString("base64url")}.c`],
  ])("rejects an id token that is %s", async (_name, token) => {
    const loaded = await load();
    fetchMock.mockResolvedValueOnce(grant(nonceFor(loaded), { id_token: token }));
    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, STATE),
    ).rejects.toThrow("unexpected identity");
  });

  it("fails when Google rejects the code", async () => {
    const { provider } = await load();
    provider.buildAuthUrl(provider.config, REDIRECT, "state-reject", "challenge-1");
    fetchMock.mockResolvedValueOnce(
      tokenReply(
        { error: "invalid_grant", error_description: "Malformed auth code." },
        { status: 400 },
      ),
    );
    await expect(
      provider.exchangeToken(provider.config, "bad", REDIRECT, VERIFIER, "state-reject"),
    ).rejects.toThrow(/^Google sign-in failed \(400 invalid_grant\)$/);
  });

  it("fails when the proving refresh does not work", async () => {
    const loaded = await load();
    fetchMock
      .mockResolvedValueOnce(grant(nonceFor(loaded)))
      .mockResolvedValueOnce(tokenReply({ error: "invalid_grant" }, { status: 400 }));
    await expect(
      loaded.provider.exchangeToken(loaded.provider.config, "code-1", REDIRECT, VERIFIER, STATE),
    ).rejects.toThrow("Google sign-in check failed (token refresh). Sign in again.");
  });
});
