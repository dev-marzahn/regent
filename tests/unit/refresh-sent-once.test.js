import { generateKeyPairSync } from "node:crypto";
import http from "node:http";
import https from "node:https";
import net from "node:net";
import { basename } from "node:path";
import { setImmediate } from "node:timers/promises";
import { inspect } from "node:util";
import forge from "node-forge";
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vite-plus/test";
import { openIsolatedDb } from "./helpers/libSharedDb.js";
import { sourceFiles } from "./helpers/sourceFiles.js";

const loopback = vi.hoisted(() => ({ httpPort: 0, httpsPort: 0, ca: "", failure: null, sent: 0 }));

vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    fetch: async (url, options) => {
      loopback.sent += 1;
      if (loopback.failure) throw loopback.failure;
      const { hostname, host, pathname, search } = new URL(url);
      if (hostname === "127.0.0.1") return actual.fetch(url, options);
      const address = `http://127.0.0.1:${loopback.httpPort}/${host}${pathname}${search}`;
      return actual.fetch(address, options);
    },
  };
});
vi.mock("dns", async (importOriginal) => {
  class Resolver {
    setServers() {}
    resolve4(_name, done) {
      done(null, ["127.0.0.1"]);
    }
  }
  return { ...(await importOriginal()), Resolver };
});
vi.mock("net", async (importOriginal) => {
  const actual = await importOriginal();
  class Socket extends actual.Socket {
    connect(port, ...rest) {
      return super.connect(port === 443 ? loopback.httpsPort : port, ...rest);
    }
  }
  return { ...actual, default: { ...actual.default, Socket } };
});
vi.mock("https", async (importOriginal) => {
  const actual = await importOriginal();
  const request = (options, done) => actual.default.request({ ...options, ca: loopback.ca }, done);
  return { ...actual, default: { ...actual.default, request } };
});
vi.mock("../../open-sse/utils/retryDelay.js", async (importOriginal) => ({
  ...(await importOriginal()),
  retryDelay: async () => {},
}));

function selfSignedCertificate(host) {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
  });
  const certificate = forge.pki.createCertificate();
  certificate.publicKey = forge.pki.publicKeyFromPem(publicKey);
  certificate.serialNumber = "01";
  certificate.validity.notBefore = new Date(Date.now() - 60_000);
  certificate.validity.notAfter = new Date(Date.now() + 3_600_000);
  const name = [{ name: "commonName", value: host }];
  certificate.setSubject(name);
  certificate.setIssuer(name);
  certificate.setExtensions([
    { name: "basicConstraints", cA: true },
    { name: "subjectAltName", altNames: [{ type: 2, value: host }] },
  ]);
  certificate.sign(forge.pki.privateKeyFromPem(privateKey), forge.md.sha256.create());
  return { key: privateKey, cert: forge.pki.certificateToPem(certificate) };
}

const breaksBeforeAnswering = (request) => request.socket.destroy();
const breaksWhileAnswering = (request, response) => {
  response.writeHead(200, { "content-type": "application/json", "content-length": "1000" });
  response.write('{"access_token":"demo-', () => request.socket.destroy());
};
const answersOk = (_request, response) => {
  response.writeHead(200, { "content-type": "application/json" });
  response.end("{}");
};
const refusesAccess = (request, response) => {
  const isReachabilityCheck = request.method === "HEAD";
  if (isReachabilityCheck) return answersOk(request, response);
  response.writeHead(401, { "content-type": "application/json" });
  response.end('{"error":{"message":"expired"}}');
};

const service = { received: [], connections: new Set(), answerRefresh: null, answerOther: null };
const isRefresh = ({ headers, body }) =>
  `${JSON.stringify(headers)}${body}`.includes("demo-refresh");

async function serve(request, response) {
  const onNewConnection = !service.connections.has(request.socket);
  service.connections.add(request.socket);
  let body = "";
  for await (const chunk of request) body += chunk;
  const { headers } = request;
  const target = headers["x-relay-target"]
    ? `${new URL(headers["x-relay-target"]).host}${headers["x-relay-path"]}`
    : `${headers["host"].startsWith("127.") ? "" : headers["host"]}${request.url}`;
  const received = { address: target.replace(/^\//, ""), headers, body, onNewConnection };
  service.received.push(received);
  const answer = isRefresh(received) ? service.answerRefresh : service.answerOther;
  answer(request, response);
}

const certificate = selfSignedCertificate("api2.cursor.sh");
const onRequest = (request, response) => {
  serve(request, response).catch(() => request.socket.destroy());
};
const plainServer = http.createServer(onRequest);
const secureServer = https.createServer(certificate, onRequest);
const tunnel = http.createServer();
tunnel.on("connect", ({ url }, client) => {
  const [host, port] = url.split(":");
  const target = net.connect(host === "127.0.0.1" ? Number(port) : loopback.httpPort, "127.0.0.1");
  target.on("connect", () => {
    client.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    target.pipe(client);
    client.pipe(target);
  });
  target.on("error", () => client.destroy());
  client.on("error", () => target.destroy());
  target.on("close", () => client.destroy());
});
const servers = [plainServer, secureServer, tunnel];
await Promise.all(
  servers.map((server) => new Promise((resolve) => server.listen(0, "127.0.0.1", resolve))),
);
loopback.httpPort = plainServer.address().port;
loopback.httpsPort = secureServer.address().port;
loopback.ca = certificate.cert;

const store = await openIsolatedDb("refresh-sent-once-");
await store.db.updateSettings({ requireApiKey: false });
const { proxyAwareFetch } = await import("open-sse/utils/proxyFetch.js");
const { asOneRequest, refreshCredentialsWithProxy, refreshProxyOptions, sendRefreshOnce } =
  await import("open-sse/utils/proxyScope.js");
const { refreshTokenByProvider, refreshWithRetry } =
  await import("open-sse/services/tokenRefresh.js");
const { PROVIDERS, PROVIDER_OAUTH } = await import("open-sse/config/providers.js");
const { getExecutor } = await import("open-sse/executors/index.js");
const { generateDpopKey } = await import("open-sse/utils/dpop.js");
const { handleEmbeddingsCore } = await import("open-sse/handlers/embeddingsCore.js");
const { handleImageGenerationCore } = await import("open-sse/handlers/imageGenerationCore.js");
const { handleVideoProxyCore } = await import("open-sse/handlers/videoCore.js");
const { handleChat } = await import("@/sse/handlers/chat.js");
const { handleEmbeddings } = await import("@/sse/handlers/embeddings.js");
const { GET: readResetCredits } =
  await import("@/app/api/usage/[connectionId]/codex-reset-credits/route.js");
const { GET: readUsage } = await import("@/app/api/usage/[connectionId]/usage.js");
const { runBackgroundTokenRefreshTick } = await import("@/sse/services/backgroundTokenRefresh.js");
const { POST: testConnection } = await import("@/app/api/providers/[id]/test/route.js");
const { POST: importKiroToken } = await import("@/app/api/oauth/kiro/import/route.js");
const { GET: listModels } = await import("@/app/api/providers/[id]/models/route.js");
const { default: hiddenTrae } = await import("open-sse/providers/registry/trae.js");
const { settleRequestBackgroundWork } = await import("./helpers/requestBackgroundWork.js");
PROVIDER_OAUTH.trae = hiddenTrae.oauth;

const dpopJwk = await generateDpopKey();

let printed;
beforeEach(() => {
  Object.assign(service, {
    received: [],
    answerRefresh: breaksBeforeAnswering,
    answerOther: answersOk,
  });
  Object.assign(loopback, { failure: null, sent: 0 });
  printed = [];
  for (const method of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, method).mockImplementation((...entries) => {
      printed.push(entries.map((entry) => inspect(entry, { depth: 8 })).join(" "));
    });
  }
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(async () => {
  await settleRequestBackgroundWork();
  store.close();
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
});

const ROUTES = {
  "without a proxy": {},
  "through a proxy": {
    connectionProxyEnabled: true,
    connectionProxyUrl: `http://127.0.0.1:${tunnel.address().port}`,
  },
  "through a relay": { vercelRelayUrl: `http://127.0.0.1:${loopback.httpPort}/relay` },
};
const ROUTE_NAMES = Object.keys(ROUTES);

let accountNumber = 0;
function newAccount() {
  accountNumber += 1;
  return {
    accessToken: `demo-access-${accountNumber}`,
    refreshToken: `session_rt_demo-refresh-${accountNumber}+/="`,
    providerSpecificData: { clientId: "oaiapp_client", dpopJwk },
  };
}

const refreshAhead = (provider, account, route) =>
  refreshTokenByProvider(provider, account, null, route).catch(() => null);
const refreshAfterRefusal = (provider, account, route) =>
  refreshWithRetry(() => refreshCredentialsWithProxy(getExecutor(provider), account, null, route));

const refreshes = () => service.received.filter(isRefresh);
const timesSentTo = () => {
  const times = {};
  for (const { address } of refreshes()) times[address] = (times[address] ?? 0) + 1;
  return times;
};
async function openConnection(address, route) {
  const reply = await proxyAwareFetch(address, { method: "POST", body: "{}" }, route);
  await reply.text();
  await setImmediate();
}

const SIGN_INS = [...new Set([...Object.keys(PROVIDERS), ...Object.keys(PROVIDER_OAUTH)])];
const KNOWN_TO_REFRESH = [
  "antigravity",
  "chatgpt",
  "claude",
  "cline",
  "clinepass",
  "codebuddy-cn",
  "codebuddy-intl",
  "codex",
  "gemini",
  "gemini-cli",
  "github",
  "google-ai-plan",
  "grok-cli",
  "iflow",
  "kimi",
  "kiro",
  "minimax-code",
  "minimax-code-global",
  "nous",
  "opencode-go",
  "opencode-zen",
  "trae",
  "xai",
];

describe.each(ROUTE_NAMES)("a refresh whose connection breaks, %s", (routeName) => {
  const route = ROUTES[routeName];

  it.each([
    {
      when: "ahead of a request",
      refresh: refreshAhead,
      known: KNOWN_TO_REFRESH,
    },
    {
      when: "after a refusal",
      refresh: refreshAfterRefusal,
      known: [
        ...KNOWN_TO_REFRESH.filter((id) => !/^(codebuddy|iflow|trae|nous|xai)/.test(id)),
        "cursor",
      ],
    },
    {
      when: "ahead of a request that is then refused",
      refresh: async (...signIn) => {
        await refreshAhead(...signIn);
        await refreshAfterRefusal(...signIn);
      },
      known: [...KNOWN_TO_REFRESH, "cursor"],
    },
  ])("$when, is sent once for every provider", async ({ refresh, known }) => {
    service.answerOther = refusesAccess;
    const sentBy = new Map();
    for (const breaks of [breaksBeforeAnswering, breaksWhileAnswering]) {
      service.answerRefresh = breaks;
      for (const provider of SIGN_INS) {
        service.received = [];
        await refresh(provider, newAccount(provider), route);
        const times = timesSentTo();
        if (refreshes().length > 0) sentBy.set(provider, times);
        expect({ provider, times }).toEqual({
          provider,
          times: Object.fromEntries(Object.keys(times).map((address) => [address, 1])),
        });
      }
    }
    expect([...sentBy.keys()]).toEqual(expect.arrayContaining(known));
  });

  it.each([
    ["ahead of a request", refreshAhead],
    ["after a refusal", refreshAfterRefusal],
  ])("%s, is noticed however the provider sends the token", async (_when, refresh) => {
    service.answerOther = breaksBeforeAnswering;
    for (const provider of SIGN_INS) {
      const account = newAccount();
      service.received = [];
      await refresh(provider, account, route);
      const sendAgain = vi.fn();
      await sendRefreshOnce({ ...account }, null, refreshProxyOptions(route), sendAgain);

      expect({ provider, sentAgain: sendAgain.mock.calls.length > 0 }).toEqual({
        provider,
        sentAgain: service.received.length === 0,
      });
    }
  });
});

describe("the connection of a refresh", () => {
  it.each(
    ROUTE_NAMES.flatMap((routeName) => [
      { routeName, provider: "kimi", address: `${PROVIDERS.kimi.refreshUrl}` },
      { routeName, provider: "cursor", address: "https://api2.cursor.sh/oauth/token" },
    ]),
  )("is new for each $provider refresh $routeName", async ({ routeName, provider, address }) => {
    const route = ROUTES[routeName];
    service.answerRefresh = answersOk;
    await openConnection(address, route);

    await refreshCredentialsWithProxy(getExecutor(provider), newAccount(provider), null, route);
    await refreshCredentialsWithProxy(getExecutor(provider), newAccount(provider), null, route);

    expect(refreshes().map(({ onNewConnection }) => onNewConnection)).toEqual([true, true]);
  });

  it.each(ROUTE_NAMES)("stays open for the other requests %s", async (routeName) => {
    const address = "https://api.example.invalid/v1/chat";
    await openConnection(address, ROUTES[routeName]);
    await openConnection(address, ROUTES[routeName]);

    expect(service.received.at(-1).onNewConnection).toBe(false);
  });
});

describe("a refresh that could not be sent", () => {
  const failsWith = (cause) => Object.assign(new TypeError("fetch failed"), { cause });
  const connectFailure = (code) => Object.assign(new Error(code), { code, syscall: "connect" });

  it.each([
    ["the connection was refused", connectFailure("ECONNREFUSED")],
    ["the name did not resolve", Object.assign(new Error("no name"), { code: "ENOTFOUND" })],
    ["no address answered", new AggregateError([connectFailure("ETIMEDOUT")])],
    ["the certificate is wrong", Object.assign(new Error("bad"), { code: "CERT_HAS_EXPIRED" })],
  ])("is tried again: %s", async (_reason, cause) => {
    loopback.failure = failsWith(cause);

    await refreshAfterRefusal("kimi", newAccount("kimi"), null);

    expect(loopback.sent).toBe(3);
  });
});

const PAUSE_IS_OVER_MS = 10_001;
const passTime = (ms) => vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + ms });

async function breakThenRefreshLater(account) {
  await refreshAhead("kimi", { ...account }, null);
  passTime(PAUSE_IS_OVER_MS);
  await refreshAfterRefusal("kimi", { ...account }, null);
}

describe("a handler that can refresh twice for one request", () => {
  const handlerModules = import.meta.glob("../../src/sse/handlers/*.js");
  const refreshingHandlers = sourceFiles(handlerModules)
    .filter(({ source }) => source.includes("checkAndRefreshToken"))
    .map(({ file }) => `../../src/sse/handlers/${basename(file)}`);
  const usageRoutes = import.meta.glob([
    "../../src/app/api/usage/[[]connectionId[]]/usage.js",
    "../../src/app/api/usage/[[]connectionId[]]/codex-reset-credits/route.js",
  ]);
  const isHandler = (name) => /^(handle[A-Z]|GET$|POST$)/.test(name);

  const runOnFirstUse = (target, run) =>
    new Proxy(target, {
      get(object, key) {
        run();
        const value = Reflect.get(object, key, object);
        return typeof value === "function" ? value.bind(object) : value;
      },
    });

  it.each([
    ...refreshingHandlers.map((path) => [path, handlerModules[path]]),
    ...Object.entries(usageRoutes),
  ])("holds a broken refresh back until it is done: %s", async (_path, load) => {
    const handlers = Object.entries(await load()).filter(([name]) => isHandler(name));
    expect(handlers).not.toEqual([]);
    const sentBy = {};
    for (const [name, handle] of handlers) {
      service.received = [];
      const refreshing = [];
      const refreshInside = () => {
        if (refreshing.length === 0) refreshing.push(breakThenRefreshLater(newAccount()));
      };
      const request = new Request("http://localhost/v1/demo", { method: "POST", body: "{}" });
      const context = { params: Promise.resolve({ connectionId: "unknown" }) };

      await handle(runOnFirstUse(request, refreshInside), runOnFirstUse(context, refreshInside));
      await Promise.all(refreshing);
      sentBy[name] = refreshes().length;
    }
    expect(sentBy).toEqual(Object.fromEntries(handlers.map(([name]) => [name, 1])));
  });

  it("is looked for in every handler and usage route", () => {
    expect(refreshingHandlers.length).toBeGreaterThanOrEqual(8);
    expect(Object.keys(usageRoutes)).toHaveLength(2);
  });
});

describe("the refresh token of a broken refresh", () => {
  it("can be sent by another request ten seconds later", async () => {
    const account = newAccount();
    await refreshAfterRefusal("kimi", { ...account }, null);
    passTime(PAUSE_IS_OVER_MS);
    await refreshAfterRefusal("kimi", { ...account }, null);

    expect(refreshes()).toHaveLength(2);
  });

  it("is not sent by a request that was running when another request's refresh broke", async () => {
    const account = newAccount();
    const breakInAnotherRequest = asOneRequest(refreshAhead);
    await asOneRequest(async () => {
      await breakInAnotherRequest("kimi", { ...account }, null);
      passTime(PAUSE_IS_OVER_MS);
      await refreshAfterRefusal("kimi", { ...account }, null);
    })();

    expect(refreshes()).toHaveLength(1);
  });

  it("is not sent again by work that outlives its answered request", async () => {
    const account = newAccount();
    const { straggler } = await asOneRequest(async () => ({
      straggler: breakThenRefreshLater(account),
    }))();
    await straggler;

    expect(refreshes()).toHaveLength(1);
  });

  it("is held back in every copy of the module, and the log says so without it", async () => {
    const account = newAccount();
    await refreshAhead("kimi", { ...account }, null);
    const copy = await import("../../open-sse/utils/proxyScope.js?second-copy");
    const log = { warn: vi.fn() };
    const refresh = vi.fn();
    await copy.sendRefreshOnce({ ...account }, log, copy.refreshProxyOptions(null), refresh);

    expect(refresh).not.toHaveBeenCalled();
    expect(log.warn.mock.calls.join()).toContain("Refresh not sent");
    expect(log.warn.mock.calls.join()).not.toContain("demo-refresh");
  });

  it("stays usable when another request of the refresh broke", async () => {
    service.answerOther = breaksBeforeAnswering;
    service.answerRefresh = (_request, response) => response.writeHead(500).end();
    await refreshAfterRefusal("github", newAccount(), null);

    expect(refreshes()).toHaveLength(3);
  });
});

describe("the import of a Kiro token whose refresh breaks", () => {
  it.each([
    ["a personal token", {}],
    ["a token of an organization", { clientId: "demo-client", clientSecret: "demo-secret" }],
  ])("sends %s once and stores no account", async (_kind, client) => {
    const { refreshToken } = newAccount();
    const importToken = async () => {
      const response = await importKiroToken(
        new Request("http://localhost/import", {
          method: "POST",
          body: JSON.stringify({ refreshToken, ...client }),
        }),
      );
      return { status: response.status, ...(await response.json()) };
    };
    await openConnection("https://kiro.example.invalid/", null);

    const answers = [await importToken(), await importToken()];

    expect(refreshes()).toMatchObject([{ onNewConnection: true }]);
    expect(answers).toEqual([
      { status: 500, error: expect.any(String) },
      { status: 500, error: expect.stringContaining("Wait ten seconds, then try again") },
    ]);
    expect(await store.db.getProviderConnections({ provider: "kiro" })).toEqual([]);
    expect([...printed, JSON.stringify(answers)].join("\n")).not.toContain("demo-refresh");
  });
});

describe("a broken refresh of a stored account", () => {
  const HOUR_MS = 3_600_000;
  const LASTING = 1000 * HOUR_MS;
  const EXPIRED = -HOUR_MS;
  const messages = [{ role: "user", content: "hi" }];

  const chat = ({ provider }) =>
    handleChat(
      new Request("http://localhost/v1/chat/completions", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: `${provider}/demo-model`, messages, stream: false }),
      }),
    );
  const embed = (credentials) =>
    handleEmbeddingsCore({
      body: { input: "hi" },
      modelInfo: { provider: credentials.provider, model: "demo-model" },
      credentials,
      log: console,
    });
  const draw = (credentials) =>
    handleImageGenerationCore({
      body: { prompt: "a tree" },
      modelInfo: { provider: credentials.provider, model: "demo-model" },
      credentials,
      log: console,
    });
  const film = (credentials) =>
    handleVideoProxyCore({
      provider: credentials.provider,
      action: "generations",
      rawBody: "{}",
      contentType: "application/json",
      credentials,
      log: console,
    });
  const refreshInBackground = (account) =>
    runBackgroundTokenRefreshTick({
      loadConnections: async () => [account],
      sleep: async () => {},
    });
  const test = ({ id }) =>
    testConnection(new Request("http://localhost/test", { method: "POST" }), {
      params: Promise.resolve({ id }),
    });

  const CALLERS = [
    { caller: "chat, before the request", provider: "kimi", expiresInMs: EXPIRED, call: chat },
    { caller: "chat, after a 401", provider: "kimi", expiresInMs: LASTING, call: chat },
    { caller: "embeddings", provider: "gemini", expiresInMs: LASTING, call: embed },
    { caller: "images", provider: "gemini", expiresInMs: LASTING, call: draw },
    { caller: "video", provider: "xai", expiresInMs: LASTING, call: film },
    {
      caller: "the background refresh",
      provider: "kimi",
      expiresInMs: EXPIRED,
      call: refreshInBackground,
    },
    { caller: "the connection test", provider: "kimi", expiresInMs: EXPIRED, call: test },
    {
      caller: "the connection test, after a 401",
      provider: "opencode-go",
      expiresInMs: LASTING,
      call: test,
    },
    {
      caller: "the list of Kiro's models",
      provider: "kiro",
      expiresInMs: LASTING,
      call: ({ id }) =>
        listModels(new Request("http://localhost/models"), { params: Promise.resolve({ id }) }),
    },
  ];

  async function storeAccount({ provider, expiresInMs, routeName }) {
    const signIn = newAccount();
    const account = await store.db.createProviderConnection({
      ...signIn,
      provider,
      name: `Demo ${accountNumber}`,
      authType: "oauth",
      isActive: true,
      expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
      lastRefreshAt: new Date().toISOString(),
      providerSpecificData: { ...signIn.providerSpecificData, ...ROUTES[routeName] },
    });
    onTestFinished(() => store.db.deleteProviderConnection(account.id));
    return account;
  }

  const post = (path, body) => new Request(`http://localhost/v1/${path}`, { method: "POST", body });

  it.each([
    { kind: "chat", provider: "kimi", refusals: 1, send: chat },
    {
      kind: "combo",
      provider: "kimi",
      refusals: 2,
      send: async () => {
        const combo = await store.db.createCombo({
          name: "demo-combo",
          models: ["kimi/model-a", "kimi/model-b"],
        });
        onTestFinished(() => store.db.deleteCombo(combo.id));
        const body = { model: "demo-combo", messages, stream: false };
        return handleChat(post("chat/completions", JSON.stringify(body)));
      },
    },
    {
      kind: "embeddings",
      provider: "gemini",
      refusals: 1,
      send: () =>
        handleEmbeddings(
          post("embeddings", JSON.stringify({ model: "gemini/demo-model", input: "hi" })),
        ),
    },
    {
      kind: "reset credits",
      provider: "codex",
      refusals: 1,
      send: ({ id }) =>
        readResetCredits(new Request("http://localhost/credits"), {
          params: Promise.resolve({ connectionId: id }),
        }),
    },
    {
      kind: "usage",
      provider: "codex",
      refusals: 1,
      send: ({ id }) =>
        readUsage(new Request("http://localhost/usage"), {
          params: Promise.resolve({ connectionId: id }),
        }),
    },
  ])(
    "is not sent again by the same $kind request, however late its 401s arrive",
    async ({ provider, refusals, send }) => {
      service.answerOther = (request, response) => {
        passTime(PAUSE_IS_OVER_MS);
        refusesAccess(request, response);
      };
      const routeName = "without a proxy";
      const account = await storeAccount({ provider, expiresInMs: EXPIRED, routeName });

      await send(account);

      expect(service.received.length - refreshes().length).toBeGreaterThanOrEqual(refusals);
      expect(refreshes()).toHaveLength(1);
    },
  );

  it.each(ROUTE_NAMES.flatMap((routeName) => CALLERS.map((caller) => ({ ...caller, routeName }))))(
    "$caller, $routeName: is sent once and changes no token",
    async ({ provider, expiresInMs, call, routeName }) => {
      service.answerOther = refusesAccess;
      const account = await storeAccount({ provider, expiresInMs, routeName });
      const { accessToken, refreshToken } = account;

      const answer = await call(account);

      expect(refreshes()).toMatchObject([{ onNewConnection: true }]);
      expect(await store.db.getProviderConnectionById(account.id)).toMatchObject({
        accessToken,
        refreshToken,
      });
      const reply = answer?.response ?? answer;
      const shown = [...printed, reply ? await reply.text() : ""].join("\n");
      expect(shown).not.toMatch(/demo-(access|refresh)-/);
    },
  );
});
