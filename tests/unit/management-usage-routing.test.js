import http from "node:http";
import { afterAll, beforeAll, expect, it, vi } from "vite-plus/test";
import { openIsolatedDb } from "./helpers/libSharedDb.js";

const KEY = "test-mgmt-key";
const HOUR_MS = 3_600_000;
const inHours = (hours) => new Date(Date.now() + hours * HOUR_MS).toISOString();

const upstreamAnswers = {
  "/oauth/token": { access_token: "refreshed", refresh_token: "rotated", expires_in: 3600 },
  "/backend-api/wham/usage": {
    rate_limit: {
      limit_reached: false,
      primary_window: { used_percent: 18, limit_window_seconds: 18_000 },
    },
  },
};
const relay = http.createServer((req, res) => {
  const answer = upstreamAnswers[req.headers["x-relay-path"]];
  res.writeHead(answer ? 200 : 404, { "content-type": "application/json" });
  res.end(JSON.stringify(answer ?? {}));
});

let handle;
let management;
let auth;

beforeAll(async () => {
  vi.stubEnv("REGENT_MANAGEMENT_KEY", KEY);
  await new Promise((resolve) => relay.listen(0, "127.0.0.1", resolve));
  handle = await openIsolatedDb("regent-management-routing-");
  management = await import("@/app/v0/management/[endpoint]/route.js");
  auth = await import("@/sse/services/auth.js");
});

afterAll(async () => {
  handle?.close();
  vi.unstubAllEnvs();
  await new Promise((resolve) => relay.close(resolve));
});

it("never routes to a turned-off account whose usage read refreshed its sign-in and lifted its rate limit", async () => {
  const { db } = handle;
  const pool = await db.createProxyPool({
    name: "relay",
    type: "vercel",
    proxyUrl: `http://127.0.0.1:${relay.address().port}`,
  });
  const { id } = await db.createProviderConnection({
    provider: "codex",
    authType: "oauth",
    email: "off@example.com",
    accessToken: "expired",
    refreshToken: "refresh",
    expiresAt: inHours(-1),
    providerSpecificData: { proxyPoolId: pool.id },
  });
  await db.updateProviderConnection(id, {
    isActive: false,
    testStatus: "unavailable",
    errorCode: 429,
    lastErrorAt: inHours(-1),
    modelLock___all: inHours(1),
  });

  const response = await management.GET(
    new Request("http://localhost/v0/management/usage", {
      headers: { authorization: `Bearer ${KEY}` },
    }),
    { params: Promise.resolve({ endpoint: "usage" }) },
  );

  const { accounts } = await response.json();
  expect(accounts).toMatchObject([{ id, windows: [{ id: "session", usedPercent: 18 }] }]);
  expect(await db.getProviderConnectionById(id)).toMatchObject({
    accessToken: "refreshed",
    testStatus: "active",
    isActive: false,
  });
  expect(await auth.getProviderCredentials("codex")).toBeNull();
});
