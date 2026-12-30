import { inspect } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const saved = vi.hoisted(() => ({ connections: new Map(), updates: [] }));
const db = vi.hoisted(() => ({
  getProviderConnectionById: async (id) => structuredClone(saved.connections.get(id)) || null,
  getProviderConnections: async () => structuredClone([...saved.connections.values()]),
  updateProviderConnection: async (id, update) => {
    saved.updates.push(update);
    return { ...saved.connections.get(id), ...update };
  },
}));
vi.mock("@/lib/localDb", () => db);
vi.mock("@/models", () => db);
vi.mock("@/lib/network/connectionProxy", () => ({
  resolveConnectionProxyConfig: async () => ({}),
}));
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => globalThis.fetch(...args),
}));
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal()),
  fetch: (...args) => globalThis.fetch(...args),
}));

import { GET as listModels } from "@/app/api/providers/[id]/models/route.js";
import { POST as testConnection } from "@/app/api/providers/[id]/test/route.js";
import { POST as testAll } from "@/app/api/providers/test-batch/route.js";
import { AI_PROVIDERS } from "@/shared/constants/providers";

const PROVIDERS = [
  ...Object.keys(AI_PROVIDERS),
  "openai-compatible-lab",
  "anthropic-compatible-lab",
];
const KEYS_WITH_A_LINE_BREAK = [
  ["inside", "invented-first\ninvented-second"],
  ["before and inside", "\ninvented-first\ninvented-second"],
  ["after", "invented-first-invented-second\n"],
];
const REFRESH_TOKEN = "invented-refresh-token";
const ISSUED_ACCESS_TOKEN = "invented-issued-access";
const ISSUED_REFRESH_TOKEN = "invented-issued-refresh";
const ISSUED_TOKENS = {
  access_token: ISSUED_ACCESS_TOKEN,
  accessToken: ISSUED_ACCESS_TOKEN,
  refresh_token: ISSUED_REFRESH_TOKEN,
  refreshToken: ISSUED_REFRESH_TOKEN,
  expires_in: 3600,
  expiresIn: 3600,
};

let refusalStatus;
let refusalText;
let logged;

async function service(url, init) {
  const request = new Request(url, init);
  const body = await request.text();
  if (body.includes(REFRESH_TOKEN)) return Response.json(ISSUED_TOKENS);
  const received = `${decodeURIComponent(request.url)} ${inspect([...request.headers])} ${body}`;
  return Response.json({ error: { message: refusalText(received) } }, { status: refusalStatus });
}

beforeEach(() => {
  saved.connections.clear();
  saved.updates = [];
  refusalStatus = 401;
  refusalText = (received) => `account_blocked for ${received}`;
  logged = [];
  vi.stubGlobal("fetch", vi.fn(service));
  for (const method of ["debug", "log", "info", "warn", "error"]) {
    vi.spyOn(console, method).mockImplementation((...entries) => {
      logged.push(entries.map((entry) => (typeof entry === "string" ? entry : inspect(entry))));
    });
  }
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function connect(provider, credentials) {
  saved.connections.set(provider, {
    id: provider,
    provider,
    isActive: true,
    providerSpecificData: {
      baseUrl: "https://lab.example/v1",
      azureEndpoint: "https://lab.example",
      accountId: "lab",
      accessKeyId: "lab-access-key-id",
      region: "us-east-1",
    },
    ...credentials,
  });
}
const withKey = (apiKey) => ({ authType: "apikey", apiKey });
const withSignIn = (accessToken) => ({
  authType: "oauth",
  accessToken,
  refreshToken: REFRESH_TOKEN,
  expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
});

const answerOf = async (reply) => (await reply).json();
const post = (body) =>
  new Request("http://localhost/api", { method: "POST", body: JSON.stringify(body) });
const paramsOf = (id) => ({ params: Promise.resolve({ id }) });
const testOf = (id) => answerOf(testConnection(post({}), paramsOf(id)));
const testOfAll = () => answerOf(testAll(post({ mode: "all" })));
const modelsOf = (id) => answerOf(listModels(new Request("http://localhost/api"), paramsOf(id)));

const everythingShown = (answer) => inspect([answer, saved.updates, logged], { depth: null });
const logText = () => logged.flat().join("\n");

describe.each(KEYS_WITH_A_LINE_BREAK)("a key with a line break %s", (_, key) => {
  it.each(PROVIDERS)("%s: the connection test fails without showing it", async (provider) => {
    connect(provider, withKey(key));

    const answer = await testOf(provider);

    expect(answer.valid).not.toBe(true);
    expect(answer.error).toEqual(expect.any(String));
    expect(everythingShown(answer)).not.toContain("invented-");
  });

  it("Test all shows it for no provider", async () => {
    for (const provider of PROVIDERS) connect(provider, withKey(key));

    const answer = await testOfAll();

    expect(answer.results).toHaveLength(PROVIDERS.length);
    expect(answer.summary.passed).toBe(0);
    expect(everythingShown(answer)).not.toContain("invented-");
  });

  it.each(PROVIDERS)("%s: a failed model list doesn't show it", async (provider) => {
    for (const credentials of [withKey(key), withSignIn(key)]) {
      connect(provider, credentials);

      const answer = await modelsOf(provider);

      expect(inspect([answer, logged], { depth: null })).not.toContain("invented-");
    }
  });
});

describe("the connection test", () => {
  it("still says what went wrong", async () => {
    connect("openai", withKey("invented-first\ninvented-second"));

    const { error } = await testOf("openai");

    expect(error).toContain("[REDACTED]");
    expect(error).toContain("invalid header value");
    expect(saved.updates).toEqual([expect.objectContaining({ lastError: error })]);
  });

  it("hides a token issued during the test when the service repeats it", async () => {
    refusalStatus = 403;
    const expired = { expiresAt: new Date(0).toISOString() };
    connect("gemini-cli", { ...withSignIn("invented-expired-token"), ...expired });

    const { error } = await testOf("gemini-cli");

    expect(error).toContain("account_blocked");
    expect(error).not.toContain("invented-");
    expect(saved.updates).toEqual([
      expect.objectContaining({
        accessToken: ISSUED_ACCESS_TOKEN,
        refreshToken: ISSUED_REFRESH_TOKEN,
      }),
      expect.objectContaining({ lastError: error }),
    ]);
  });

  it.each(["cline", "gemini-cli"])("%s: hides a sign-in that can't be sent", async (provider) => {
    connect(provider, withSignIn("invented-first\ninvented-second"));

    const answers = [await testOf(provider), await testOfAll()];

    expect(answers[0].error).toContain("invalid header value");
    expect(everythingShown(answers)).not.toContain("invented-");
  });
});

describe("a model list the service refuses", () => {
  it.each(PROVIDERS)("%s: shows no key or token the service repeats", async (provider) => {
    for (const credentials of [withKey("invented-key"), withSignIn("invented-access-token")]) {
      connect(provider, credentials);

      const answer = await modelsOf(provider);

      expect(inspect([answer, logged], { depth: null })).not.toContain("invented-");
    }
  });

  it.each(["openai", "gemini", "openai-compatible-lab", "ollama-local"])(
    "%s: the log keeps the service's reason",
    async (provider) => {
      connect(provider, withKey("invented-key"));

      await modelsOf(provider);

      expect(logText()).toContain("account_blocked");
    },
  );

  it.each(["codex", "gemini-cli", "grok-cli", "kiro"])(
    "%s: hides the refreshed token and keeps the reason",
    async (provider) => {
      connect(provider, withSignIn("invented-access-token"));

      const shown = inspect([await modelsOf(provider), logged], { depth: null });

      expect(saved.updates).toEqual([
        expect.objectContaining({ accessToken: ISSUED_ACCESS_TOKEN }),
      ]);
      expect(shown).toContain("account_blocked");
      expect(shown).not.toContain("invented-");
    },
  );

  it("shows no start of a token in a shortened warning", async () => {
    const token = `invented-${"long-".repeat(60)}token`;
    refusalText = () => `account_blocked for ${token}`;
    connect("grok-cli", { ...withSignIn(token), refreshToken: undefined });

    const { warning } = await modelsOf("grok-cli");

    expect(warning).toContain("account_blocked");
    expect(warning).not.toContain("invented-");
  });

  it("passes on a warning without a secret unchanged", async () => {
    refusalText = () => "plan has no models";
    connect("codex", withSignIn("invented-access-token"));

    const { warning } = await modelsOf("codex");

    expect(warning).toBe(
      'Failed to fetch Codex models: 401 {"error":{"message":"plan has no models"}}',
    );
  });
});
