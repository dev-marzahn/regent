import { afterAll, beforeEach, describe, expect, it, onTestFinished, vi } from "vite-plus/test";
import { openIsolatedDb } from "./helpers/libSharedDb.js";

const service = vi.hoisted(() => ({ received: [], answerToken: null }));

vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal()),
  fetch: async (url, { headers = {}, body } = {}) => {
    const sent = Object.fromEntries(new Headers(headers));
    const { origin, pathname } = new URL(url);
    const target = sent["x-relay-target"];
    const address = target ? `${target}${sent["x-relay-path"]}` : `${origin}${pathname}`;
    service.received.push({ address, route: target ? String(url) : "direct", sent, body });
    return answerTo(address, sent);
  },
}));
vi.mock("../../open-sse/utils/retryDelay.js", async (importOriginal) => ({
  ...(await importOriginal()),
  retryDelay: async () => {},
}));

const RELAY = "http://127.0.0.1:9/relay";
const TOKEN_ADDRESS = "https://api.anthropic.com/v1/oauth/token";
const CHAT_ADDRESS = "https://api.anthropic.com/v1/messages";
const HOUR_MS = 3_600_000;
const NEW_ACCESS_TOKEN = "sk-ant-oat01-fake-new-token";

function answerTo(address, { authorization }) {
  if (address === TOKEN_ADDRESS) return service.answerToken();
  if (!address.startsWith(CHAT_ADDRESS)) return Response.json({}, { status: 404 });
  if (authorization !== `Bearer ${NEW_ACCESS_TOKEN}`) {
    return Response.json({ type: "error", error: { message: "expired" } }, { status: 401 });
  }
  return Response.json({
    id: "msg_1",
    type: "message",
    role: "assistant",
    model: "claude-opus-5-5",
    content: [{ type: "text", text: "hello" }],
    stop_reason: "end_turn",
    usage: { input_tokens: 1, output_tokens: 1 },
  });
}

const store = await openIsolatedDb("claude-sign-in-");
await store.db.updateSettings({ requireApiKey: false });
const relayPool = await store.db.createProxyPool({ name: "demo", type: "vercel", proxyUrl: RELAY });
const { handleChat } = await import("@/sse/handlers/chat.js");
const { POST: testConnection } = await import("@/app/api/providers/[id]/test/route.js");
const { POST: signIn } = await import("@/app/api/oauth/[provider]/[action]/route.js");
const { settleRequestBackgroundWork } = await import("./helpers/requestBackgroundWork.js");

const answers = (reply, status = 200) => {
  service.answerToken = () =>
    new Response(typeof reply === "string" ? reply : JSON.stringify(reply), { status });
};
const sentTo = (address) => service.received.filter((request) => request.address === address);

let accountNumber = 0;
async function storedAccount(expiresInMs) {
  accountNumber += 1;
  const account = await store.db.createProviderConnection({
    provider: "claude",
    name: `Demo ${accountNumber}`,
    authType: "oauth",
    isActive: true,
    accessToken: `sk-ant-oat01-fake-old-token-${accountNumber}`,
    refreshToken: `sk-ant-ort01-fake-old-refresh-${accountNumber}`,
    expiresAt: new Date(Date.now() + expiresInMs).toISOString(),
    lastRefreshAt: new Date().toISOString(),
    providerSpecificData: { proxyPoolId: relayPool.id },
  });
  onTestFinished(() => store.db.deleteProviderConnection(account.id));
  return account;
}

const chat = () =>
  handleChat(
    new Request("http://localhost/v1/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "claude/claude-opus-5-5",
        messages: [{ role: "user", content: "hi" }],
        stream: false,
      }),
    }),
  );
const testAccount = ({ id }) =>
  testConnection(new Request("http://localhost/test", { method: "POST" }), {
    params: Promise.resolve({ id }),
  });

beforeEach(() => {
  service.received = [];
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    vi.spyOn(console, level).mockImplementation(() => {});
  }
  return () => vi.restoreAllMocks();
});
afterAll(async () => {
  await settleRequestBackgroundWork();
  store.close();
});

const CHAT_FAILURE = {
  status: 503,
  body: {
    error: {
      message: expect.stringMatching(/^\[claude\/claude-opus-5-5\] \[401\]: .*"message":"expired"/),
    },
  },
};
const TEST_FAILURE = {
  status: 200,
  body: { valid: false, error: "Token expired and refresh failed" },
};

describe.each([
  {
    when: "ahead of a chat",
    expiresInMs: -HOUR_MS,
    use: chat,
    failure: CHAT_FAILURE,
    refreshesSent: { unread: 4, withoutTokens: 2 },
  },
  {
    when: "after a chat got a 401",
    expiresInMs: 1000 * HOUR_MS,
    use: chat,
    failure: CHAT_FAILURE,
    refreshesSent: { unread: 3, withoutTokens: 1 },
  },
  {
    when: "in the account test",
    expiresInMs: -HOUR_MS,
    use: testAccount,
    failure: TEST_FAILURE,
    refreshesSent: { unread: 1, withoutTokens: 1 },
  },
])(
  "a stored Claude Code account refreshed $when",
  ({ expiresInMs, use, failure, refreshesSent }) => {
    it("sends the library's request once through the account's relay", async () => {
      const account = await storedAccount(expiresInMs);
      answers({ access_token: NEW_ACCESS_TOKEN, expires_in: 28800 });

      expect((await use(account)).status).toBe(200);

      const [refresh, ...repeated] = sentTo(TOKEN_ADDRESS);
      expect(repeated).toEqual([]);
      expect(refresh.route).toBe(RELAY);
      expect(JSON.parse(refresh.body)).toEqual({
        grant_type: "refresh_token",
        refresh_token: account.refreshToken,
        client_id: "9d1c250a-e61b-44d9-88ed-5944d1962f5e",
      });
    });

    it.each([
      { reply: "a new refresh token", rotated: "sk-ant-ort01-fake-new-refresh" },
      { reply: "no refresh token", rotated: undefined },
    ])("stores the tokens of a reply with $reply", async ({ rotated }) => {
      const account = await storedAccount(expiresInMs);
      answers({ access_token: NEW_ACCESS_TOKEN, refresh_token: rotated, expires_in: 28800 });

      await use(account);

      const stored = await store.db.getProviderConnectionById(account.id);
      expect(stored.accessToken).toBe(NEW_ACCESS_TOKEN);
      expect(stored.refreshToken).toBe(rotated ?? account.refreshToken);
      expect(stored.isActive).toBe(true);
      const lifetime = new Date(stored.expiresAt) - Date.now();
      expect(Math.round(lifetime / HOUR_MS)).toBe(8);
    });

    it.each([
      { reply: "a refusal", body: { error: "invalid_grant" }, status: 400, outcome: "unread" },
      { reply: "a page", body: "<html>blocked</html>", status: 200, outcome: "unread" },
      { reply: "a list", body: ["sk-ant-oat01-fake"], status: 200, outcome: "withoutTokens" },
      { reply: "a text", body: '"sk-ant-oat01-fake"', status: 200, outcome: "withoutTokens" },
      { reply: "a number", body: "1", status: 200, outcome: "withoutTokens" },
      { reply: "null", body: "null", status: 200, outcome: "withoutTokens" },
    ])("fails and keeps the stored tokens when the reply is $reply", async (answer) => {
      const account = await storedAccount(expiresInMs);
      answers(answer.body, answer.status);

      const response = await use(account);

      expect(response.status).toBe(failure.status);
      expect(await response.json()).toMatchObject(failure.body);
      expect(sentTo(TOKEN_ADDRESS)).toHaveLength(refreshesSent[answer.outcome]);
      const stored = await store.db.getProviderConnectionById(account.id);
      expect(stored.accessToken).toBe(account.accessToken);
      expect(stored.refreshToken).toBe(account.refreshToken);
      expect(stored.expiresAt).toBe(account.expiresAt);
    });
  },
);

describe("a sign-in to Claude Code", () => {
  const exchange = ({ code, state } = { code: "fake-code#state-from-page", state: "fake-state" }) =>
    signIn(
      new Request("http://localhost/api/oauth", {
        method: "POST",
        body: JSON.stringify({
          code,
          redirectUri: "http://localhost:20128/callback",
          codeVerifier: "fake-verifier",
          state,
        }),
      }),
      { params: Promise.resolve({ provider: "claude", action: "exchange" }) },
    );

  it("stores the account it was given tokens for", async () => {
    answers({
      access_token: NEW_ACCESS_TOKEN,
      refresh_token: "sk-ant-ort01-fake-new-refresh",
      expires_in: 28800,
      scope: "user:inference",
    });

    const response = await exchange();

    expect(response.status).toBe(200);
    expect(sentTo(TOKEN_ADDRESS)).toHaveLength(1);
    const { connection } = await response.json();
    onTestFinished(() => store.db.deleteProviderConnection(connection.id));
    expect(await store.db.getProviderConnectionById(connection.id)).toMatchObject({
      accessToken: NEW_ACCESS_TOKEN,
      refreshToken: "sk-ant-ort01-fake-new-refresh",
      scope: "user:inference",
    });
  });

  it("sends a null state when neither the code nor the request has one", async () => {
    answers({ error: "invalid_grant" }, 400);

    await exchange({ code: "fake-code" });

    const [request] = sentTo(TOKEN_ADDRESS);
    expect(JSON.parse(request.body)).toMatchObject({ code: "fake-code", state: null });
  });

  it.each([
    {
      reply: "a refusal",
      body: { error: "invalid_grant" },
      status: 400,
      message: 'Token exchange failed: {"error":"invalid_grant"}',
    },
    {
      reply: "a page",
      body: "<html>blocked</html>",
      status: 200,
      message: expect.stringContaining("is not valid JSON"),
    },
    {
      reply: "a list",
      body: ["sk-ant-oat01-fake"],
      status: 200,
      message: "Token exchange failed: the reply is not a JSON object",
    },
    {
      reply: "null",
      body: "null",
      status: 200,
      message: "Token exchange failed: the reply is not a JSON object",
    },
  ])("fails and stores nothing when the reply is $reply", async ({ body, status, message }) => {
    answers(body, status);

    const response = await exchange();

    expect(response.status).toBe(500);
    expect(await response.json()).toMatchObject({ error: message });
    expect(await store.db.getProviderConnections({ provider: "claude" })).toEqual([]);
  });
});
