import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const sent = vi.hoisted(() => []);

vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    proxyAwareFetch: vi.fn(async (url, init, proxyOptions) => {
      sent.push({ url, init, proxyOptions });
      return new Response(
        JSON.stringify({ access_token: "opaque-fresh", refresh_token: "session_rt_next", expires_in: 3600 }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }),
  };
});

import { CursorExecutor } from "../../open-sse/executors/cursor.js";
import { refreshCredentialsWithProxy } from "../../open-sse/utils/proxyScope.js";
import { cursorSessionNeedsRefresh } from "../../open-sse/utils/cursorSession.js";
import { generateDpopKey } from "../../open-sse/utils/dpop.js";

const STRICT_PROXY = {
  connectionProxyEnabled: true,
  connectionProxyUrl: "http://127.0.0.1:9",
  strictProxy: true,
};

async function sessionCredentials(overrides = {}) {
  return {
    accessToken: "opaque-stale",
    refreshToken: "session_rt_current",
    expiresAt: new Date(Date.now() - 60_000).toISOString(),
    providerSpecificData: {
      machineId: "a".repeat(64),
      dpopJwk: await generateDpopKey(),
      ...STRICT_PROXY,
    },
    ...overrides,
  };
}

beforeEach(() => {
  sent.length = 0;
});

describe("Cursor session refresh", () => {
  it("sends the rotating refresh through the scoped connect-only proxy options", async () => {
    const credentials = await sessionCredentials();
    const result = await refreshCredentialsWithProxy(new CursorExecutor(), credentials, null, STRICT_PROXY);
    expect(result.accessToken).toBe("opaque-fresh");
    expect(sent).toHaveLength(1);
    expect(sent[0].proxyOptions).toMatchObject({
      connectionProxyUrl: "http://127.0.0.1:9",
      strictProxy: true,
      directFallback: "connect-only",
    });
  });

  it("carries an absolute expiry so the retry after a refresh sends the fresh token", async () => {
    const credentials = await sessionCredentials();
    expect(cursorSessionNeedsRefresh(credentials)).toBe(true);
    const result = await new CursorExecutor().refreshCredentials(credentials, null);
    expect(Date.parse(result.expiresAt)).toBeGreaterThan(Date.now() + 3_000_000);
    Object.assign(credentials, result);
    expect(cursorSessionNeedsRefresh(credentials)).toBe(false);
  });

  it("does not answer 401 for a session that was just refreshed", async () => {
    const executor = new CursorExecutor();
    const credentials = await sessionCredentials();
    Object.assign(credentials, await executor.refreshCredentials(credentials, null));
    const opened = vi.fn(() => ({
      responseHeaders: Promise.resolve({ ":status": 200 }),
      write() {},
      end() {},
      close() {},
      async read() {
        return { value: undefined, done: true };
      },
    }));
    executor.openAgentHttp2Stream = opened;
    const result = await executor.execute({
      model: "gpt-5.2",
      body: { messages: [{ role: "user", content: "hi" }] },
      stream: false,
      credentials,
      proxyOptions: null,
    });
    expect(result.response.status).not.toBe(401);
    expect(opened).toHaveBeenCalledTimes(1);
    expect(opened.mock.calls[0][1].authorization).toContain("opaque-fresh");
  });
});
