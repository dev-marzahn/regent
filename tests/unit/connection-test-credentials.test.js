import { inspect } from "node:util";
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { openIsolatedDb } from "./helpers/libSharedDb.js";

const network = vi.hoisted(() => ({ answer: null }));
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal()),
  fetch: (...args) => network.answer(...args),
}));

function answerEveryRequest(answer) {
  network.answer = answer;
  vi.stubGlobal("fetch", answer);
}

const { OAUTH_TEST_CONFIG } = await import("@/app/api/providers/[id]/test/testUtils.js");
const REFRESHABLE = Object.keys(OAUTH_TEST_CONFIG).filter(
  (id) => OAUTH_TEST_CONFIG[id].refreshable,
);
const PROBED = REFRESHABLE.filter((id) => !OAUTH_TEST_CONFIG[id].checkExpiry);
const CHECKED_BY_EXPIRY = REFRESHABLE.filter((id) => OAUTH_TEST_CONFIG[id].checkExpiry);

const { generateDpopKey } = await import("open-sse/utils/dpop.js");
const dpopJwk = await generateDpopKey();

const HOUR_MS = 60 * 60 * 1000;
const XAI_ENDPOINTS = {
  authorization_endpoint: "https://accounts.x.ai/oauth2/auth",
  token_endpoint: "https://accounts.x.ai/oauth2/token",
};

let store;
let testConnection;
let resolveQoderCredentials;
let printed;
let accountNumber = 0;

beforeAll(async () => {
  store = await openIsolatedDb("connection-test-credentials-");
  ({ POST: testConnection } = await import("@/app/api/providers/[id]/test/route.js"));
  ({ resolveQoderCredentials } = await import("open-sse/services/qoderModels.js"));
});
afterAll(() => store.close());

beforeEach(() => {
  printed = [];
  for (const method of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, method).mockImplementation((...entries) => {
      printed.push(entries.map((entry) => inspect(entry, { depth: 8 })).join(" "));
    });
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

async function connect(provider, fields) {
  accountNumber += 1;
  return store.db.createProviderConnection({
    provider,
    name: `Demo ${accountNumber}`,
    email: `demo-${accountNumber}@example.test`,
    isActive: true,
    ...fields,
  });
}

async function runTest(id) {
  const response = await testConnection(new Request("http://localhost/test", { method: "POST" }), {
    params: Promise.resolve({ id }),
  });
  const text = await response.text();
  const saved = await store.db.getProviderConnectionById(id);
  const shown = [text, saved.lastError ?? "", ...printed].join("\n");
  return { answer: JSON.parse(text), saved, shown };
}

const passes = () => Response.json({ id: "demo" });
const refuses = (secrets) =>
  Response.json({ error: { message: `refused ${secrets}` } }, { status: 401 });
const answersWithAnError = (secrets) =>
  Response.json({ error: { message: `broken for ${secrets}` } }, { status: 500 });
const cannotBeReached = (secrets) => {
  throw new Error(`socket closed after ${secrets}`);
};
const TEST_RESULTS = [passes, refuses, answersWithAnError, cannotBeReached];

const EXPIRED = { signIn: "an expired sign-in", expiresInMs: -HOUR_MS };
const REFUSED_FIRST = { signIn: "a sign-in the service refuses", expiresInMs: 1000 * HOUR_MS };

const probedCases = PROBED.flatMap((provider) => [
  { provider, ...EXPIRED },
  { provider, ...REFUSED_FIRST },
]);
const checkedByExpiryCases = CHECKED_BY_EXPIRY.map((provider) => ({ provider, ...EXPIRED }));

async function signIn(provider, expiresInMs, providerSpecificData = {}) {
  const account = accountNumber + 1;
  const tokensOfRound = (round) => ({
    accessToken: `demo-access-${account}-${round}`,
    refreshToken: `demo-refresh-${account}-${round}`,
  });
  const connection = await connect(provider, {
    authType: "oauth",
    ...tokensOfRound(0),
    expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
    lastRefreshAt: new Date().toISOString(),
    providerSpecificData: { dpopJwk, ...providerSpecificData },
  });
  return { id: connection.id, tokensOfRound };
}

const issues = ({ tokens }) =>
  Response.json({
    ...tokens,
    access_token: tokens.accessToken,
    refresh_token: tokens.refreshToken,
    expires_in: 3600,
    expiresIn: 3600,
  });
const refusesRefresh = ({ sent }) =>
  Response.json({ error: "invalid_grant", error_description: sent }, { status: 400 });
const losesRefreshAnswer = () => {
  throw new Error("response lost");
};

function signInService({ tokensOfRound }, { answerTest = passes, answerRefresh = issues } = {}) {
  const refreshes = [];
  const testedWith = [];
  let round = 0;
  const answer = async (url, init = {}) => {
    const address = String(url);
    const headers = new Headers(init.headers);
    const sent = `${[...headers].join(" ")} ${init.body ?? ""}`;
    if (init.method === "HEAD") return new Response(null);
    if (address.includes("/.well-known/")) return Response.json(XAI_ENDPOINTS);
    if (address.endsWith("/agent-key"))
      return Response.json({ api_key: tokensOfRound(round).accessToken });

    const refreshToken = sent.match(/demo-refresh-\d+-\d+/)?.[0];
    if (refreshToken) {
      refreshes.push({ address, refreshToken });
      if (refreshToken !== tokensOfRound(round).refreshToken) return refusesRefresh({ sent });
      const reply = answerRefresh({ tokens: tokensOfRound(round + 1), sent });
      if (reply.ok) round += 1;
      return reply;
    }
    const accessToken = headers.get("authorization");
    testedWith.push(accessToken);
    return accessToken?.endsWith("-0") ? refuses(sent) : answerTest(sent);
  };
  return { answer, refreshes, testedWith };
}

function serveSignIn(account, behaviour) {
  const service = signInService(account, behaviour);
  answerEveryRequest(service.answer);
  return service;
}

function serveSignInThroughRealProxyFetch(account, behaviour) {
  const service = signInService(account, behaviour);
  network.answer = service.answer;
  return service;
}

describe("a connection test that refreshes the sign-in", () => {
  async function expectNewTokensKept({ provider, expiresInMs, answerTest }) {
    const account = await signIn(provider, expiresInMs);
    const service = serveSignIn(account, { answerTest });

    const { answer, saved, shown } = await runTest(account.id);

    const valid = answerTest === passes;
    expect(answer).toMatchObject({ valid, refreshed: true });
    expect(saved).toMatchObject({
      ...account.tokensOfRound(1),
      testStatus: valid ? "active" : "error",
    });
    expect(saved.providerSpecificData.dpopJwk).toEqual(dpopJwk);
    expect(Date.parse(saved.expiresAt)).toBeGreaterThan(Date.now());
    expect(service.refreshes.map(({ refreshToken }) => refreshToken)).toEqual([
      account.tokensOfRound(0).refreshToken,
    ]);
    expect(shown).not.toMatch(/demo-(access|refresh)-/);
  }

  it.each(
    probedCases.flatMap((signInCase) =>
      TEST_RESULTS.map((answerTest) => ({ ...signInCase, answerTest, result: answerTest.name })),
    ),
  )("$provider, $signIn, $result: keeps the new tokens", expectNewTokensKept);

  it.each(checkedByExpiryCases)("$provider, $signIn: keeps the new tokens", (signInCase) =>
    expectNewTokensKept({ ...signInCase, answerTest: passes }),
  );

  it.each([...checkedByExpiryCases, ...probedCases])(
    "$provider, $signIn: a refused refresh changes no token",
    async ({ provider, expiresInMs }) => {
      const account = await signIn(provider, expiresInMs);
      const service = serveSignIn(account, { answerRefresh: refusesRefresh });

      const { answer, saved, shown } = await runTest(account.id);

      expect(service.refreshes).toHaveLength(1);
      expect(saved).toMatchObject(account.tokensOfRound(0));
      expect(answer).toMatchObject({ valid: false, refreshed: false });
      expect(service.testedWith.join()).not.toContain("undefined");
      expect(shown).not.toMatch(/demo-(access|refresh)-/);
    },
  );

  it.each(REFRESHABLE)(
    "%s: a refresh whose answer the proxy loses is not sent again without the proxy",
    async (provider) => {
      const account = await signIn(provider, EXPIRED.expiresInMs, {
        connectionProxyEnabled: true,
        connectionProxyUrl: "http://proxy.example.test:8080",
      });
      const service = serveSignInThroughRealProxyFetch(account, {
        answerRefresh: losesRefreshAnswer,
      });

      const { answer, saved } = await runTest(account.id);

      expect(service.refreshes).toHaveLength(1);
      expect(saved).toMatchObject(account.tokensOfRound(0));
      expect(answer).toMatchObject({ valid: false, refreshed: false });
    },
  );

  it("refreshes a Kiro account with a Microsoft sign-in at Microsoft", async () => {
    const tokenEndpoint = "https://login.microsoftonline.com/demo/oauth2/v2.0/token";
    const account = await signIn("kiro", EXPIRED.expiresInMs, {
      authMethod: "external_idp",
      clientId: "demo-client",
      tokenEndpoint,
      scope: "demo-scope offline_access",
    });
    const service = serveSignIn(account);

    const { answer, saved } = await runTest(account.id);

    expect(service.refreshes.map(({ address }) => address)).toEqual([tokenEndpoint]);
    expect(answer).toMatchObject({ valid: true, refreshed: true });
    expect(saved).toMatchObject(account.tokensOfRound(1));
  });

  it("reports the retry's own error, not a revoked token", async () => {
    const account = await signIn("codex", REFUSED_FIRST.expiresInMs);
    serveSignIn(account, { answerTest: answersWithAnError });

    const { answer } = await runTest(account.id);

    expect(answer).toMatchObject({ valid: false, error: "API returned 500", refreshed: true });
  });

  it.each([EXPIRED, REFUSED_FIRST])(
    "$signIn: the test fails when the new tokens can't be saved",
    async ({ expiresInMs }) => {
      const account = await signIn("codex", expiresInMs);
      serveSignIn(account);
      store.adapter.exec(
        `CREATE TRIGGER refuse_new_sign_in BEFORE UPDATE ON providerConnections
         WHEN json_extract(NEW.data, '$.expiresAt') IS NOT json_extract(OLD.data, '$.expiresAt')
         BEGIN SELECT RAISE(ABORT, 'refused'); END`,
      );
      onTestFinished(() => store.adapter.exec("DROP TRIGGER refuse_new_sign_in"));

      const { answer, saved, shown } = await runTest(account.id);

      expect(answer).toMatchObject({ valid: false, refreshed: false });
      expect(answer.error).toContain("could not be saved");
      expect(saved).toMatchObject({ ...account.tokensOfRound(0), testStatus: "error" });
      expect(shown).not.toMatch(/demo-(access|refresh)-/);
    },
  );
});

describe.each([
  { provider: "qoder", exchange: "https://openapi.qoder.sh/api/v1/jobToken/exchange" },
  { provider: "qoder-cn", exchange: "https://openapi.qoder.com.cn/api/v1/jobToken/exchange" },
])("the test of a $provider key", ({ provider, exchange }) => {
  let acceptedKeys;
  let asked;
  beforeEach(() => {
    asked = [];
    answerEveryRequest(async (url, init) => {
      asked.push(String(url));
      if (String(url) !== exchange) return new Response("no such path", { status: 404 });
      const key = JSON.parse(init.body).personal_token;
      return acceptedKeys.includes(key)
        ? Response.json({ token: "jt-demo-job-token" })
        : new Response(`unknown key ${key}`, { status: 401 });
    });
  });
  const connectKey = (apiKey) => connect(provider, { authType: "apikey", apiKey });

  it("passes for a key its own site accepts", async () => {
    acceptedKeys = ["pt-demo-right-key"];
    const { id } = await connectKey("pt-demo-right-key");

    const { answer, saved } = await runTest(id);

    expect(answer).toMatchObject({ valid: true, error: null });
    expect(saved.testStatus).toBe("active");
    expect(asked).toEqual([exchange]);
  });

  it("fails for a key revoked since the last chat, without showing it", async () => {
    acceptedKeys = ["pt-demo-revoked-key"];
    const { id } = await connectKey("pt-demo-revoked-key");
    await resolveQoderCredentials({ provider, apiKey: "pt-demo-revoked-key" });
    acceptedKeys = [];

    const { answer, saved, shown } = await runTest(id);

    expect(answer.valid).toBe(false);
    expect(answer.error).toContain("401");
    expect(saved.testStatus).toBe("error");
    expect(shown).not.toMatch(/demo-(revoked-key|job-token)/);
  });

  it("fails for a key without pt-, which chat can't use", async () => {
    acceptedKeys = ["pt-demo-bare-key", "demo-bare-key"];
    const { id } = await connectKey("demo-bare-key");

    const { answer, shown } = await runTest(id);

    expect(answer.valid).toBe(false);
    expect(answer.error).toContain("must start with pt-");
    expect(shown).not.toContain("demo-bare-key");
  });
});
