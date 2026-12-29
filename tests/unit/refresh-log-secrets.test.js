import { inspect } from "node:util";
import { exportPKCS8, generateKeyPair } from "jose";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const connections = vi.hoisted(() => new Map());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => globalThis.fetch(...args),
}));
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: async () => ({}),
}));
vi.mock("@/lib/localDb", () => ({
  getProviderConnectionById: async (id) => connections.get(id) || null,
  updateProviderConnection: async () => ({}),
}));
vi.mock("@/models", () => ({
  getProviderConnectionById: async (id) => connections.get(id) || null,
  createProviderConnection: async () => ({ id: "imported" }),
}));

const { PROVIDERS, PROVIDER_OAUTH } = await import("../../open-sse/config/providers.js");
const { generateDpopKey } = await import("../../open-sse/utils/dpop.js");
const { refreshCredentialsWithProxy } = await import("../../open-sse/utils/proxyScope.js");
const { getExecutor } = await import("../../open-sse/executors/index.js");
const { getAccessToken, refreshTokenByProvider, refreshVertexToken } =
  await import("../../open-sse/services/tokenRefresh.js");
const { resolveQoderCredentials } = await import("../../open-sse/services/qoderModels.js");
const { runBackgroundTokenRefreshTick } =
  await import("../../src/sse/services/backgroundTokenRefresh.js");
const { POST: importKiroToken } = await import("../../src/app/api/oauth/kiro/import/route.js");
const { GET: listModels } = await import("../../src/app/api/providers/[id]/models/route.js");
const { testSingleConnection } = await import("../../src/app/api/providers/[id]/test/testUtils.js");

const { default: hiddenTrae } = await import("../../open-sse/providers/registry/trae.js");
PROVIDER_OAUTH.trae = hiddenTrae.oauth;

const dpopJwk = await generateDpopKey();
const { privateKey } = await generateKeyPair("RS256", { extractable: true });
const vertexPrivateKey = await exportPKCS8(privateKey);

const providerAnswers = vi.fn();
beforeEach(() => {
  connections.clear();
  providerAnswers.mockReset();
  vi.stubGlobal("fetch", async (url, init) => providerAnswers(String(url), init));
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

let accountNumber = 0;
function newAccount(specific = {}) {
  accountNumber += 1;
  return {
    refreshToken: `invented-refresh-token-${accountNumber}`,
    accessToken: `invented-access-token-${accountNumber}`,
    providerSpecificData: {
      clientId: "oaiapp_client",
      clientSecret: `invented-client-secret-${accountNumber}`,
      dpopJwk,
      ...specific,
    },
  };
}

function withStoredPrefix(account) {
  const issuedToken = account.accessToken;
  account.accessToken = `workos:${issuedToken}`;
  return { account, issuedToken };
}

function connect(id, provider) {
  const account = { ...newAccount(), id, provider, authType: "oauth", isActive: true };
  account.expiresAt = new Date(Date.now() - 1000).toISOString();
  connections.set(id, account);
  return account;
}

const ownClientSecret = (id) => {
  const secret = PROVIDERS[id]?.clientSecret;
  return secret?.length > 1 ? secret : null;
};

const secretsOf = (account, id) =>
  [
    account.refreshToken,
    account.accessToken,
    account.providerSpecificData.clientSecret,
    ownClientSecret(id),
  ]
    .filter(Boolean)
    .join(" ");

function expectNoSecret(text, id) {
  expect(text).not.toContain("invented-");
  if (ownClientSecret(id)) expect(text).not.toContain(ownClientSecret(id));
}

const recorder =
  (lines) =>
  (...entries) => {
    lines.push(entries.map((entry) => inspect(entry)).join(" "));
  };

function recordingLog() {
  const lines = [];
  const record = recorder(lines);
  return {
    log: { debug: record, info: record, warn: record, error: record },
    text: () => lines.join("\n"),
  };
}

const json = (body, status = 200) => Response.json(body, { status });
const refusal = (secrets) => ({
  error: `account_blocked for ${secrets}`,
  msg: `account_blocked for ${secrets}`,
  code: 11,
});
const refuses = (secrets) => json(refusal(secrets), 400);
const answersWithoutToken = (secrets) => json(refusal(secrets));
const answersWithText = (secrets) => new Response(secrets);
const breaksOff = (secrets) => {
  throw new Error(`socket closed after ${secrets}`);
};

const WAYS_TO_FAIL = [refuses, answersWithoutToken, answersWithText, breaksOff];
const REASON_IN_THE_LOG = new Map([
  [refuses, "account_blocked"],
  [breaksOff, "socket closed"],
]);

const XAI_ENDPOINTS = {
  authorization_endpoint: "https://accounts.x.ai/oauth2/auth",
  token_endpoint: "https://accounts.x.ai/oauth2/token",
};
const tokenEndpointAnswers = (answer) =>
  providerAnswers.mockImplementation((url, init) =>
    url.includes("/.well-known/") ? json(XAI_ENDPOINTS) : answer(url, init),
  );

const REFRESHED_PROVIDERS = [
  "gemini-cli",
  "antigravity",
  "google-ai-plan",
  "claude",
  "codex",
  "chatgpt",
  "iflow",
  "github",
  "kiro",
  "xai",
  "grok-cli",
  "gcli",
  "codebuddy-cn",
  "codebuddy-intl",
  "trae",
  "cline",
  "clinepass",
  "kimi",
  "kimi-coding",
  "minimax-code",
  "minimax-code-global",
  "nous",
  "opencode-go",
  "opencode-zen",
];
const LOGS_NO_REFUSAL = "chatgpt";
const REFRESHED_AFTER_A_401 = [
  "gemini-cli",
  "antigravity",
  "google-ai-plan",
  "claude",
  "codex",
  "chatgpt",
  "gemini",
  "github",
  "kiro",
  "grok-cli",
  "cline",
  "clinepass",
  "kimi",
  "minimax-code",
  "minimax-code-global",
  "opencode-go",
  "opencode-zen",
];

const thrownText = (error) => `${error.message} ${error.stack}`;

describe("the log of a refresh that fails", () => {
  it.each(
    REFRESHED_PROVIDERS.flatMap((id) => WAYS_TO_FAIL.map((fail) => ({ id, way: fail.name, fail }))),
  )("$id $way: no secret of the account", async ({ id, fail }) => {
    const account = newAccount();
    tokenEndpointAnswers(() => fail(secretsOf(account, id)));
    const { log, text } = recordingLog();

    const thrown = await refreshTokenByProvider(id, account, log).then(() => "", thrownText);

    const logged = `${text()}\n${thrown}`;
    expect(providerAnswers).toHaveBeenCalled();
    expectNoSecret(logged, id);
    if (REASON_IN_THE_LOG.has(fail) && !(fail === refuses && id === LOGS_NO_REFUSAL)) {
      expect(logged).toContain(REASON_IN_THE_LOG.get(fail));
      expect(logged).toContain("[REDACTED]");
    }
  });

  it.each(REFRESHED_AFTER_A_401)("%s after a 401: no secret", async (id) => {
    for (const fail of WAYS_TO_FAIL) {
      const account = newAccount();
      tokenEndpointAnswers(() => fail(secretsOf(account, id)));
      const { log, text } = recordingLog();

      const thrown = await refreshCredentialsWithProxy(getExecutor(id), account, log).then(
        () => "",
        thrownText,
      );

      const logged = `${text()}\n${thrown}`;
      expect(providerAnswers).toHaveBeenCalled();
      expectNoSecret(logged, id);
      if (fail === breaksOff) {
        expect(logged).toContain(REASON_IN_THE_LOG.get(fail));
        expect(logged).toContain("[REDACTED]");
      }
    }
  });

  const refreshBeforeARequest = (id, account, log) => refreshTokenByProvider(id, account, log);
  const refreshOnDemand = (id, account, log) => getAccessToken(id, account, log);
  const refreshAfterA401 = (id, account, log) =>
    refreshCredentialsWithProxy(getExecutor(id), account, log);

  it.each(
    ["cline", "clinepass"].flatMap((id) =>
      [refreshBeforeARequest, refreshOnDemand, refreshAfterA401].map((refresh) => ({
        id,
        way: refresh.name,
        refresh,
      })),
    ),
  )("$id $way: no access token as the provider issued it", async ({ id, refresh }) => {
    const { account, issuedToken } = withStoredPrefix(newAccount());
    tokenEndpointAnswers(() => breaksOff(issuedToken));
    const { log, text } = recordingLog();

    await refresh(id, account, log);

    expect(text()).toContain("socket closed after [REDACTED]");
    expectNoSecret(text());
  });

  it("shows the status and the provider's reason", async () => {
    const account = newAccount();
    tokenEndpointAnswers(() =>
      json({ error: "blocked", detail: `token ${account.accessToken} is on hold` }, 403),
    );
    const { log, text } = recordingLog();

    await getAccessToken("gemini", account, log);

    expect(text()).toContain("status: 403");
    expect(text()).toContain('{"error":"blocked","detail":"token [REDACTED] is on hold"}');
  });

  it.each([
    { authMethod: "idc" },
    {
      authMethod: "external_idp",
      tokenEndpoint: "https://login.microsoftonline.com/t/oauth2/v2.0/token",
      scope: "offline_access",
    },
  ])("Kiro with $authMethod sign-in: no secret", async (signIn) => {
    const account = newAccount(signIn);
    tokenEndpointAnswers(() => refuses(secretsOf(account)));
    const { log, text } = recordingLog();

    await refreshTokenByProvider("kiro", account, log);

    expect(text()).toContain("account_blocked");
    expectNoSecret(text());
  });

  it("hides a new refresh token that comes without an access token", async () => {
    tokenEndpointAnswers(() =>
      json({ Result: { RefreshToken: "rotated-refresh-token", Reason: "quota" } }),
    );
    const { log, text } = recordingLog();

    await refreshTokenByProvider("trae", newAccount(), log);

    expect(text()).toContain("quota");
    expect(text()).not.toContain("rotated-refresh-token");
  });
});

describe("secrets only the refresh uses", () => {
  it.each([refuses, breaksOff])("the new Nous token when the agent key: %o", async (fail) => {
    const newToken = "invented-new-token";
    tokenEndpointAnswers((url) =>
      url.endsWith("/agent-key") ? fail(newToken) : json({ access_token: newToken }),
    );
    const { log, text } = recordingLog();

    const refreshed = await refreshTokenByProvider("nous", newAccount(), log);

    expect(refreshed.accessToken).toBe(newToken);
    expect(text()).toContain(REASON_IN_THE_LOG.get(fail));
    expectNoSecret(text());
  });

  it("the new GitHub token when Copilot refuses it after a 401", async () => {
    const newToken = "invented-new-token";
    tokenEndpointAnswers((url, init) =>
      url.includes("copilot_internal")
        ? refuses(init.headers.Authorization.replace("token ", ""))
        : json({ access_token: newToken }),
    );
    const { log, text } = recordingLog();

    const refreshed = await refreshCredentialsWithProxy(getExecutor("github"), newAccount(), log);

    expect(refreshed.accessToken).toBe(newToken);
    expect(text().match(/Copilot token refresh failed: 400/g)).toHaveLength(2);
    expectNoSecret(text());
  });

  it.each([refuses, breaksOff])("the assertion of a Vertex service account: %o", async (fail) => {
    let assertion;
    tokenEndpointAnswers((_url, init) => {
      assertion = init.body.get("assertion");
      return fail(assertion);
    });
    const { log, text } = recordingLog();

    const minted = await refreshVertexToken(
      {
        type: "service_account",
        client_email: "robot@demo.test",
        private_key: vertexPrivateKey,
        project_id: "demo",
      },
      log,
    );

    expect(minted).toBeNull();
    expect(assertion).toMatch(/^ey/);
    expect(text()).toContain(REASON_IN_THE_LOG.get(fail));
    expect(text()).not.toContain(assertion);
  });

  it("the tokens of a Vertex user credential when a request needs a new one", async () => {
    const accessToken = "invented-access-token";
    const signIn = {
      type: "authorized_user",
      client_id: "client",
      client_secret: "invented-client-secret",
      refresh_token: "invented-refresh-token",
    };
    tokenEndpointAnswers(() =>
      refuses([accessToken, signIn.client_secret, signIn.refresh_token].join(" ")),
    );
    const { log, text } = recordingLog();

    const request = getExecutor("vertex").execute({
      model: "m",
      body: {},
      credentials: { accessToken, apiKey: JSON.stringify(signIn) },
      log,
    });

    await expect(request).rejects.toThrow("failed to refresh access token");
    expect(text()).toContain("account_blocked");
    expectNoSecret(text());
  });

  it("a Qoder token the exchange repeats, also where Regent cuts the answer", async () => {
    const personalToken = "pt-invented-personal-token";
    for (const answer of [
      new Response(`${"x".repeat(190)}${personalToken}`, { status: 401 }),
      new Response(`${personalToken} refused`),
    ]) {
      tokenEndpointAnswers(() => answer);

      const error = await resolveQoderCredentials({ apiKey: personalToken }).catch((e) => e);

      expect(error).toBeInstanceOf(Error);
      expect(thrownText(error)).not.toContain("pt-invent");
    }
  });
});

describe("what a failed refresh means for the account", () => {
  it("is read from the answer as it came", async () => {
    const account = { ...newAccount(), accessToken: "invalid_grant" };
    tokenEndpointAnswers(() => json({ error: "invalid_grant" }, 400));
    const { log, text } = recordingLog();

    expect(await refreshTokenByProvider("xai", account, log)).toEqual({ error: "invalid_grant" });
    expect(text()).toContain("[REDACTED]");
  });

  it("doesn't change when a secret can't be redacted or nothing is logged", async () => {
    tokenEndpointAnswers(() => refuses("unreadable"));
    const unreadableAccount = () => ({ ...newAccount(), accessToken: "invented-\ud800-token" });
    const { log, text } = recordingLog();

    expect(await refreshTokenByProvider("claude", unreadableAccount(), log)).toBeNull();
    expect(text()).toContain("[REDACTED]");
    expect(text()).not.toContain("unreadable");
    expect(await refreshTokenByProvider("claude", newAccount(), undefined)).toBeNull();
    expect(await refreshTokenByProvider("claude", newAccount(), {})).toBeNull();
  });
});

describe("the server's own log", () => {
  let printed;
  const printedText = () => printed.join("\n");
  beforeEach(() => {
    printed = [];
    for (const method of ["log", "info", "warn", "error"]) {
      vi.spyOn(console, method).mockImplementation(recorder(printed));
    }
  });

  it.each(["codebuddy-cn", "github"])("%s in the background: no secret", async (id) => {
    for (const fail of [refuses, breaksOff]) {
      const account = connect(id, id);
      tokenEndpointAnswers(() => fail(secretsOf(account)));

      await runBackgroundTokenRefreshTick({ loadConnections: async () => [account] });

      expect(printedText()).toContain(REASON_IN_THE_LOG.get(fail));
    }
    expectNoSecret(printedText());
  });

  it.each(["codex", "gemini-cli"])("%s when its models are listed: no secret", async (id) => {
    const account = connect(id, id);
    tokenEndpointAnswers((url) =>
      url.endsWith("token") ? refuses(secretsOf(account, id)) : json({}, 401),
    );

    await listModels(new Request(`http://localhost/api/providers/${id}/models`), {
      params: Promise.resolve({ id }),
    });

    expect(printedText()).toContain("account_blocked");
    expectNoSecret(printedText(), id);
  });

  it("a connection test: no secret", async () => {
    const { account, issuedToken } = withStoredPrefix(connect("tested", "cline"));
    tokenEndpointAnswers(() => breaksOff(`${secretsOf(account)} ${issuedToken}`));

    await testSingleConnection("tested");

    expect(printedText()).toContain("socket closed");
    expectNoSecret(printedText());
  });

  it.each([{}, { clientId: "client", clientSecret: "invented-client-secret" }])(
    "the import of a Kiro token with %o: no secret",
    async (client) => {
      const refreshToken = "invented-pasted-token";
      for (const fail of [refuses, answersWithText, breaksOff]) {
        tokenEndpointAnswers(() => fail(`${refreshToken} ${client.clientSecret ?? ""}`));

        const response = await importKiroToken(
          new Request("http://localhost/api/oauth/kiro/import", {
            method: "POST",
            body: JSON.stringify({ refreshToken, ...client }),
          }),
        );

        expect(response.status).toBe(500);
        expectNoSecret(await response.text());
      }
      expect(printedText()).toContain("account_blocked");
      expectNoSecret(printedText());
    },
  );
});
