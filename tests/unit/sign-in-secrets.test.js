import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const saved = vi.hoisted(() => []);
const save = vi.hoisted(() => async (connection) => {
  saved.push(connection);
  return { id: "saved", ...connection };
});
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => globalThis.fetch(...args),
}));
vi.mock("@/models", () => ({
  createProviderConnection: save,
  getProviderConnectionById: async () => null,
  updateProviderConnection: async () => ({}),
}));
vi.mock("@/lib/localDb", () => ({ getProviderConnections: async () => [] }));

const { PROVIDERS } = await import("../../src/lib/oauth/providers/index.js");
const signInRoute = await import("../../src/app/api/oauth/[provider]/[action]/route.js");
const { registerTraeSession, startTraeProxy, stopTraeProxy } =
  await import("../../src/lib/oauth/utils/server.js");
const { startChatGptProxy, stopChatGptProxy } =
  await import("../../src/lib/oauth/utils/chatgptSignIn.js");
const { startGoogleAiPlanProxy, stopGoogleAiPlanProxy } =
  await import("../../src/lib/oauth/utils/googleAiPlanSignIn.js");
const { POST: exchangeKiroSocial } =
  await import("../../src/app/api/oauth/kiro/social-exchange/route.js");
const { POST: importKiroToken } = await import("../../src/app/api/oauth/kiro/import/route.js");
const { POST: addKiroKey } = await import("../../src/app/api/oauth/kiro/api-key/route.js");
const { POST: addGitlabToken } = await import("../../src/app/api/oauth/gitlab/pat/route.js");
const { POST: addIflowCookie } = await import("../../src/app/api/oauth/iflow/cookie/route.js");
const { POST: importZedToken } = await import("../../src/app/api/oauth/zed/import/route.js");
const { getMimoAccountCookie } = await import("../../open-sse/shared/mimoAccount.js");
const { ensureServiceSession } = await import("../../src/lib/mimoLoginSession.js");

const realFetch = globalThis.fetch;
const CODE = "invented-code";
const VERIFIER = "invented-code-verifier";
const CLIENT_SECRET = "invented-client-secret";
const DEVICE_CODE = "invented-device-code";
const ACCESS_TOKEN = "invented-access-token";

const providerAnswers = vi.fn();
let logged;

beforeEach(() => {
  saved.length = 0;
  logged = [];
  providerAnswers.mockReset();
  vi.stubGlobal("fetch", async (url, init) => providerAnswers(String(url), init));
  for (const method of ["log", "info", "warn", "error"]) {
    vi.spyOn(console, method).mockImplementation((...entries) => {
      logged.push(entries.map((entry) => inspect(entry, { depth: null })).join(" "));
    });
  }
});
afterEach(() => {
  stopChatGptProxy();
  stopGoogleAiPlanProxy();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const json = (body, status = 200) => Response.json(body, { status });
const refuses = (...secrets) => new Response(`blocked for ${secrets.join(" ")}`, { status: 400 });
function unreadableAnswer(secret) {
  const cause = Object.assign(new Error(`cannot parse ${secret}`), {
    code: "HPE_INVALID_CONSTANT",
    data: `raw answer ${secret}`,
    body: {
      raw: `parsed answer ${secret}`,
      reason: new RangeError(`bad length in ${secret}`),
      attempts: [{ failure: new SyntaxError(`bad header in ${secret}`) }],
    },
  });
  const error = new TypeError(`socket closed after ${secret}`, { cause });
  cause.cause = new AggregateError([error, new Error(`first try ${secret}`)], "all tries failed");
  return error;
}
const secretsSentIn = (url, { headers, body } = {}) =>
  `${url} ${JSON.stringify(headers)} ${body}`.match(/invented-[\w-]+/g) || [];
const answerInTurn = (...answers) => {
  for (const answer of answers) providerAnswers.mockImplementationOnce(answer);
};

const post = (body) =>
  new Request("http://localhost/api/oauth", { method: "POST", body: JSON.stringify(body) });
const signIn = (provider, action, body) =>
  signInRoute.POST(post(body), { params: Promise.resolve({ provider, action }) });
const requestDeviceCode = (provider) =>
  signInRoute.GET(new Request("http://localhost/api/oauth"), {
    params: Promise.resolve({ provider, action: "device-code" }),
  });
const exchange = (provider, extra = {}) =>
  signIn(provider, "exchange", {
    code: CODE,
    codeVerifier: VERIFIER,
    redirectUri: "http://localhost/callback",
    state: "state",
    ...extra,
  });
const poll = (provider, extraData = {}) =>
  signIn(provider, "poll", { deviceCode: DEVICE_CODE, codeVerifier: VERIFIER, extraData });

async function shownBy(response) {
  const shown = await response.text();
  const log = logged.join("\n");
  expect(shown).not.toContain("invented-");
  expect(log).not.toContain("invented-");
  return { shown, log };
}

const providersSigningInWith = (isFlow) =>
  Object.keys(PROVIDERS).filter((id) => isFlow(PROVIDERS[id].flowType));

const TAKES_ITS_TOKEN_FROM_THE_CALLBACK = new Set(["trae", "zed"]);
const providersExchangingACode = providersSigningInWith((flow) =>
  flow.startsWith("authorization_code"),
).filter((id) => !TAKES_ITS_TOKEN_FROM_THE_CALLBACK.has(id));

const CALLBACK_SERVERS = {
  chatgpt: { start: () => startChatGptProxy({ port: 0 }), stop: stopChatGptProxy },
  "google-ai-plan": { start: startGoogleAiPlanProxy, stop: stopGoogleAiPlanProxy },
};

async function registerSession(provider) {
  if (!CALLBACK_SERVERS[provider]) return {};
  const { callbackUrl } = await CALLBACK_SERVERS[provider].start();
  const query = new URLSearchParams({ redirect_uri: callbackUrl });
  const authorized = await signInRoute.GET(new Request(`http://localhost/api/oauth?${query}`), {
    params: Promise.resolve({ provider, action: "authorize" }),
  });
  const { state, nonce } = await authorized.json();
  const session = { state, nonce, redirectUri: callbackUrl, codeVerifier: VERIFIER };
  const registered = await signIn(provider, "register-session", session);
  expect(await registered.json()).toEqual({ success: true });
  return session;
}

const ANSWERS_WITHOUT_ITS_REASON = new Set([
  "chatgpt",
  "google-ai-plan",
  "opencode-go",
  "opencode-zen",
  "opendesign-go",
  "kilocode",
  "codebuddy-cn",
  "codebuddy-intl",
  "glm",
]);

describe("a refused code exchange", () => {
  it.each(providersExchangingACode)("of %s shows no secret", async (provider) => {
    const ownSecret = PROVIDERS[provider].config.clientSecret;
    const session = await registerSession(provider);
    const sent = [];
    providerAnswers.mockImplementation((...request) => {
      sent.push(...secretsSentIn(...request));
      return refuses(...sent, ownSecret);
    });

    const response = await exchange(provider, {
      meta: { clientId: "oaiapp_test", clientSecret: CLIENT_SECRET },
      ...session,
    });

    expect(sent).toContain(CODE);
    expect(response.status).toBeGreaterThanOrEqual(400);
    const { shown, log } = await shownBy(response);
    if (ownSecret?.length >= 8) expect(shown + log).not.toContain(ownSecret);
    if (!ANSWERS_WITHOUT_ITS_REASON.has(provider)) expect(shown).toContain("blocked for ");
  });

  it("logs what caused a broken-off request, without the secrets the cause repeats", async () => {
    providerAnswers.mockImplementation(() => {
      throw unreadableAnswer(`${CODE} ${VERIFIER}`);
    });
    const { shown, log } = await shownBy(await exchange("claude"));
    expect(shown).toContain("socket closed after [REDACTED] [REDACTED]");
    expect(log).toContain("TypeError: socket closed after [REDACTED]");
    expect(log).toContain("code: 'HPE_INVALID_CONSTANT'");
    expect(log).toContain("data: 'raw answer [REDACTED] [REDACTED]'");
    expect(log).toContain("RangeError: bad length in [REDACTED] [REDACTED]");
    expect(log).toContain("SyntaxError: bad header in [REDACTED] [REDACTED]");
  });

  it.each([
    ["claude", `${CODE}#invented-state`, CODE],
    ["windsurf", `Bearer ${CODE}`, CODE],
    ["windsurf", `http://127.0.0.1/cb?access_token=${ACCESS_TOKEN}&state=state`, ACCESS_TOKEN],
  ])("of %s shows no secret from the pasted %s", async (provider, code, secret) => {
    providerAnswers.mockImplementation(() => refuses(secret));
    const { shown } = await shownBy(await exchange(provider, { code }));
    expect(shown).toContain("blocked for [REDACTED]");
  });

  it("shows no token from the callback address, pasted or at the callback server", async () => {
    providerAnswers.mockImplementation((url) =>
      url.includes("LoginGuidance")
        ? json({ Result: { LoginHost: "https://www.trae.ai" } })
        : json({ message: "blocked for invented-refresh-token" }),
    );
    registerTraeSession({ state: "callback-state" });
    const { callbackUrl } = await startTraeProxy();
    const code = `${callbackUrl}?refreshToken=invented-refresh-token&loginHost=www.trae.ai`;
    try {
      const pasted = await shownBy(await exchange("trae", { code }));
      expect(pasted.shown).toContain("blocked for [REDACTED]");
      const callbackPage = await shownBy(await realFetch(code));
      expect(callbackPage.shown).toContain("blocked for [REDACTED]");
    } finally {
      stopTraeProxy();
    }
  });

  it("shows no half of a token that the 200 character limit cuts", async () => {
    providerAnswers.mockImplementation(
      () => new Response(`${"x".repeat(192)}${CODE}`, { status: 400 }),
    );
    const { shown } = await shownBy(await exchange("windsurf"));
    expect(shown).toContain("x[REDACTED]");
  });

  it("shows no received token when the step after it fails", async () => {
    answerInTurn(
      () => json({ access_token: ACCESS_TOKEN }),
      () => refuses(ACCESS_TOKEN),
    );
    const { shown, log } = await shownBy(await exchange("iflow"));
    expect(shown).toContain("Failed to fetch user info: blocked for [REDACTED]");
    expect(log).toContain("blocked for [REDACTED]");
  });

  it("shows no received token when GitLab's profile request breaks off", async () => {
    answerInTurn(
      () => json({ access_token: ACCESS_TOKEN }),
      () => {
        throw new Error(`socket closed after ${ACCESS_TOKEN}`);
      },
    );
    const { shown } = await shownBy(await exchange("gitlab"));
    expect(shown).toContain("socket closed after [REDACTED]");
  });

  it.each(["gemini-cli", "antigravity"])(
    "logs why %s found no project, without the token",
    async (provider) => {
      providerAnswers.mockImplementation((url) => {
        if (url.includes("loadCodeAssist")) throw unreadableAnswer(ACCESS_TOKEN);
        if (url.includes("onboardUser")) return json({}, 400);
        return json({ access_token: ACCESS_TOKEN });
      });
      expect((await exchange(provider)).status).toBe(200);
      expect(logged.join("\n")).toContain("socket closed after [REDACTED]");
      expect(logged.join("\n")).not.toContain(ACCESS_TOKEN);
    },
  );
});

describe("a refused device sign-in", () => {
  const deviceProviders = providersSigningInWith((flow) => flow === "device_code");

  it.each(deviceProviders)("of %s shows no secret while Regent polls", async (provider) => {
    providerAnswers.mockImplementation((...request) => {
      const reason = `blocked for ${secretsSentIn(...request).join(" ")}`;
      const refusal = { error: "access_denied", error_description: reason, message: reason };
      return json({ ...refusal, msg: reason, code: 11 }, 400);
    });

    const response = await poll(provider, {
      _clientSecret: CLIENT_SECRET,
      _zcodePollToken: "invented-poll-token",
    });

    expect(response.status).toBe(200);
    const { shown } = await shownBy(response);
    expect(JSON.parse(shown)).toMatchObject({ success: false });
    if (!ANSWERS_WITHOUT_ITS_REASON.has(provider))
      expect(shown).toContain("blocked for [REDACTED]");
  });

  it("shows no client secret that Kiro registered for the sign-in", async () => {
    answerInTurn(
      () => json({ clientId: "client", clientSecret: CLIENT_SECRET }),
      () => refuses(CLIENT_SECRET),
    );
    const { shown } = await shownBy(await requestDeviceCode("kiro"));
    expect(shown).toContain("Device authorization failed: blocked for [REDACTED]");
  });

  it("shows no poll token that Regent made for GLM", async () => {
    let pollToken;
    providerAnswers.mockImplementation((_url, init) => {
      pollToken = init.headers.Authorization.replace("Bearer ", "");
      return refuses(pollToken);
    });
    const { shown, log } = await shownBy(await requestDeviceCode("glm"));
    expect(shown).toContain("ZCode OAuth init failed: blocked for [REDACTED]");
    expect(shown + log).not.toContain(pollToken);
  });

  it("shows no token GLM returned when a later request is refused", async () => {
    const ready = { status: "ready", accessToken: ACCESS_TOKEN };
    const businessToken = "invented-business-token";
    const pollGlm = () => poll("glm", { _zcodePollToken: "invented-poll-token" });

    answerInTurn(
      () => json({ data: ready }),
      () => json({ code: 11, msg: `blocked for ${ACCESS_TOKEN}` }),
    );
    expect((await shownBy(await pollGlm())).shown).toContain("blocked for [REDACTED]");

    answerInTurn(
      () => json({ data: ready }),
      () => json({ data: { access_token: businessToken } }),
      () => new Response(`${"x".repeat(192)}${businessToken}`, { status: 400 }),
    );
    expect((await shownBy(await pollGlm())).shown).toContain("x[REDACTED]");
  });

  it("stops with the reason but no token when Muse mints no key", async () => {
    answerInTurn(
      () => json({ access_token: ACCESS_TOKEN }),
      () => new Response(`${"x".repeat(192)}${ACCESS_TOKEN}`, { status: 403 }),
    );
    const { shown, log } = await shownBy(await poll("muse"));
    expect(JSON.parse(shown)).toMatchObject({ error: "exchange_failed", fatal: true });
    expect(shown).toContain("x[REDACTED]");
    expect(log).toContain("x[REDACTED]");
  });

  it("logs why Nous minted no key, without the token", async () => {
    answerInTurn(
      () => json({ access_token: ACCESS_TOKEN }),
      () => refuses(ACCESS_TOKEN),
    );
    expect((await poll("nous")).status).toBe(200);
    expect(logged.join("\n")).toContain("mint failed (400): blocked for [REDACTED]");
    expect(saved[0]).toMatchObject({ accessToken: ACCESS_TOKEN });
  });
});

describe("a sign-in with its own route", () => {
  it.each([
    ["Kiro social", exchangeKiroSocial, { code: CODE, codeVerifier: VERIFIER, provider: "google" }],
    ["Kiro token import", importKiroToken, { refreshToken: "invented-refresh-token" }],
    ["Kiro API key", addKiroKey, { apiKey: "invented-api-key" }],
    ["GitLab access token", addGitlabToken, { token: ACCESS_TOKEN }],
    ["iFlow cookie", addIflowCookie, { cookie: "BXAuth=invented-cookie; uid=1" }],
    ["Zed token import", importZedToken, { accessToken: ACCESS_TOKEN, userId: "1" }],
  ])("shows no secret when %s is refused or breaks off", async (name, route, body) => {
    const secrets = Object.values(body)
      .map((value) => value.replace(/^BXAuth=|;.*$/g, ""))
      .join(" ");

    providerAnswers.mockImplementation(() => refuses(secrets));
    const refused = await shownBy(await route(post(body)));
    expect(refused.shown + refused.log).toContain("blocked for [REDACTED]");

    providerAnswers.mockImplementation(() => {
      throw unreadableAnswer(secrets);
    });
    const brokenOff = await shownBy(await route(post(body)));
    expect(brokenOff.shown + brokenOff.log).toContain("socket closed after [REDACTED]");
  });

  it("answers with the status of the refusal, and stores the key iFlow returns", async () => {
    const cookie = { cookie: "BXAuth=invented-cookie; uid=1" };
    providerAnswers.mockImplementation(() => new Response("", { status: 403 }));
    expect((await addIflowCookie(post(cookie))).status).toBe(403);
    expect((await addGitlabToken(post({ token: ACCESS_TOKEN }))).status).toBe(401);

    answerInTurn(
      () => json({ success: true, data: { name: "key" } }),
      () => json({ success: true, data: { apiKey: "invented-api-key", expireTime: "later" } }),
    );
    expect((await addIflowCookie(post(cookie))).status).toBe(200);
    expect(saved).toEqual([
      expect.objectContaining({
        name: "key",
        apiKey: "invented-api-key",
        providerSpecificData: { cookie: "BXAuth=invented-cookie;", expireTime: "later" },
      }),
    ]);
  });

  it("shows no part of an iFlow cookie sent as the whole body", async () => {
    const response = await addIflowCookie(
      new Request("http://localhost/api/oauth", { method: "POST", body: "invented-cookie" }),
    );
    expect(response.status).toBe(500);
    const { shown } = await shownBy(response);
    expect(shown).toContain("Invalid request body");
  });

  it("shows no iFlow cookie in a refusal sent with status 200", async () => {
    const refusal = () => json({ success: false, message: "blocked for invented-cookie" });
    const cookie = { cookie: "BXAuth=invented-cookie" };

    answerInTurn(refusal);
    const first = await shownBy(await addIflowCookie(post(cookie)));
    expect(first.shown).toContain("API key fetch failed: blocked for [REDACTED]");

    answerInTurn(() => json({ success: true, data: { name: "key" } }), refusal);
    const second = await shownBy(await addIflowCookie(post(cookie)));
    expect(second.shown).toContain("API key refresh failed: blocked for [REDACTED]");

    answerInTurn(
      () => json({ success: true, data: { name: "key" } }),
      () => refuses("invented-cookie"),
    );
    const third = await shownBy(await addIflowCookie(post(cookie)));
    expect(third.shown).toContain("Failed to refresh API key: blocked for [REDACTED]");
  });
});

describe("a refused MiMo renewal", () => {
  const PASS_TOKEN = "invented/pass-token";
  const renew = () => getMimoAccountCookie({ mimoPassToken: PASS_TOKEN, region: "sgp" });
  const logOf = async (answer) => {
    providerAnswers.mockImplementation(answer);
    expect(await renew()).toBeNull();
    const log = logged.join("\n");
    expect(log).not.toMatch(/invented/);
    return log;
  };

  it("logs the status and reason without the pass token", async () => {
    const log = await logOf(() => json({ code: 70016, desc: `blocked for ${PASS_TOKEN}` }, 401));
    expect(log).toContain("http=401 code=70016");
    expect(log).toContain("blocked for [REDACTED]");
  });

  it("logs no pass token written with escaped slashes", async () => {
    const log = await logOf(
      () => new Response(`{"code":70016,"desc":"blocked for ${PASS_TOKEN.replace("/", "\\/")}"}`),
    );
    expect(log).toContain("blocked for [REDACTED]");
  });

  it("logs no half of a pass token that the 200 character limit cuts", async () => {
    const log = await logOf(() => new Response(`${"x".repeat(190)}${PASS_TOKEN}`));
    expect(log).toContain("x[REDACTED]");
  });

  it("logs no pass token when the request throws", async () => {
    const log = await logOf(() => {
      throw new Error(`socket closed after ${PASS_TOKEN}`);
    });
    expect(log).toContain("acquire threw: socket closed after [REDACTED]");
  });

  it("logs no pass token when confirming a login throws", async () => {
    const jar = new Map(
      Object.entries({ passToken: PASS_TOKEN, userId: "1" }).map(([name, value]) => [
        `${name}|account.xiaomi.com|/`,
        { name, value, domain: "account.xiaomi.com", path: "/" },
      ]),
    );
    const session = { jar, region: "sgp", upstreamBase: "https://mimo.example" };
    providerAnswers.mockImplementation((url) => {
      if (url.includes("serviceLogin"))
        return json({ code: 0, location: "https://sts.example/", nonce: 1, ssecurity: "s" });
      if (url.includes("sts.example"))
        return new Response("", { headers: { "set-cookie": "serviceToken=made-up" } });
      throw new Error(`socket closed after ${PASS_TOKEN}`);
    });
    expect(await ensureServiceSession(session)).toBe(false);
    expect(logged.join("\n")).toContain("exchange error: socket closed after [REDACTED]");
    expect(logged.join("\n")).not.toContain(PASS_TOKEN);
  });
});

describe("a sign-in that works", () => {
  it("stores the tokens as the provider sent them", async () => {
    providerAnswers.mockImplementation(() =>
      json({ access_token: ACCESS_TOKEN, refresh_token: "invented-refresh-token" }),
    );
    expect((await exchange("claude")).status).toBe(200);
    expect(saved[0]).toMatchObject({
      accessToken: ACCESS_TOKEN,
      refreshToken: "invented-refresh-token",
    });
  });

  it("returns Kiro's device code and client secret to the dashboard", async () => {
    answerInTurn(
      () => json({ clientId: "client", clientSecret: CLIENT_SECRET }),
      () => json({ deviceCode: DEVICE_CODE, userCode: "USER" }),
    );
    expect(await (await requestDeviceCode("kiro")).json()).toMatchObject({
      device_code: DEVICE_CODE,
      _clientSecret: CLIENT_SECRET,
    });
  });

  it.each(["authorization_pending", "slow_down"])("keeps polling on %s", async (error) => {
    providerAnswers.mockImplementation(() => json({ error }, 400));
    expect(await (await poll("grok-cli")).json()).toMatchObject({ error, pending: true });
  });
});
