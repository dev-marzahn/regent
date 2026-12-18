import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const transport = vi.hoisted(() => ({ fetch: null }));
vi.mock("undici", async (importOriginal) => {
  const actual = await importOriginal();
  return { ...actual, fetch: (...args) => (transport.fetch ?? actual.fetch)(...args) };
});

const { CodexExecutor } = await import("../../open-sse/executors/codex.js");
const { refreshProviderCredentials } = await import(
  "../../open-sse/services/oauthCredentialManager.js"
);
const { getRefreshLeadMs, refreshCodexToken, TOKEN_EXPIRY_BUFFER_MS } = await import(
  "../../open-sse/services/tokenRefresh.js"
);

function mockJsonFetch(payload) {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    json: () => Promise.resolve(payload),
  });
  vi.stubGlobal("fetch", fetchMock);
  transport.fetch = fetchMock;
  return fetchMock;
}

beforeEach(() => {
  vi.clearAllMocks();
  transport.fetch = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
  transport.fetch = null;
});

describe("Codex token refresh and credential lifecycle", () => {
  it("rotates refresh_token when the server returns a new one and keeps the old one otherwise", async () => {
    const fetchMock = mockJsonFetch({
      access_token: "new-access",
      refresh_token: "rotated-refresh-token",
      id_token: "new-id-token",
      expires_in: 3600,
    });

    const rotated = await refreshCodexToken("old-refresh-token", null);
    expect(rotated.refreshToken).toBe("rotated-refresh-token");
    expect(rotated.accessToken).toBe("new-access");
    expect(rotated.idToken).toBe("new-id-token");
    expect(fetchMock).toHaveBeenCalledWith(
      "https://auth.openai.com/oauth/token",
      expect.objectContaining({
        method: "POST",
        headers: expect.objectContaining({
          "Content-Type": "application/json",
          Accept: "application/json",
        }),
        body: JSON.stringify({
          client_id: "app_EMoamEEZ73f0CkXaXp7hrann",
          grant_type: "refresh_token",
          refresh_token: "old-refresh-token",
        }),
      }),
    );

    mockJsonFetch({ access_token: "new-access", expires_in: 3600 });
    const kept = await refreshCodexToken("old-refresh-token-without-rotation", null);
    expect(kept.refreshToken).toBe("old-refresh-token-without-rotation");
  });

  it("refreshes CodexExecutor credentials while preserving omitted id_token and checking stale lastRefreshAt", async () => {
    mockJsonFetch({
      access_token: "new-access",
      refresh_token: "rotated-refresh-token",
      expires_in: 3600,
    });

    const executor = new CodexExecutor();
    const result = await executor.refreshCredentials(
      {
        connectionId: "codex-1",
        refreshToken: "old-refresh-token-lifecycle",
        idToken: "old-id-token",
      },
      null,
    );
    expect(result.accessToken).toBe("new-access");
    expect(result.refreshToken).toBe("rotated-refresh-token");
    expect(result.idToken).toBe("old-id-token");
    expect(result.lastRefreshAt).toBeTruthy();
    expect(result.expiresAt).toBeTruthy();

    const farFuture = new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString();
    const staleRefresh = new Date(Date.now() - 9 * 24 * 60 * 60 * 1000).toISOString();
    const recentRefresh = new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString();

    expect(
      executor.needsRefresh({
        refreshToken: "refresh-token",
        expiresAt: farFuture,
        lastRefreshAt: staleRefresh,
      }),
    ).toBe(true);
    expect(
      executor.needsRefresh({
        refreshToken: "refresh-token",
        expiresAt: farFuture,
        lastRefreshAt: recentRefresh,
      }),
    ).toBe(false);
  });

  it("deduplicates concurrent refreshes for the same Codex connection", async () => {
    const fetchMock = mockJsonFetch({
      access_token: "new-access",
      refresh_token: "rotated-refresh-token",
      expires_in: 3600,
    });
    const credentials = {
      connectionId: "codex-single-flight",
      refreshToken: "old-refresh-token-single-flight",
    };

    const [first, second] = await Promise.all([
      refreshProviderCredentials("codex", credentials, null),
      refreshProviderCredentials("codex", credentials, null),
    ]);
    expect(first.accessToken).toBe("new-access");
    expect(second.accessToken).toBe("new-access");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("returns provider-specific early refresh lead times and falls back to the default buffer", () => {
    expect(getRefreshLeadMs("codex")).toBe(10 * 60 * 1000);
    expect(getRefreshLeadMs("claude")).toBe(4 * 60 * 60 * 1000);
    expect(getRefreshLeadMs("iflow")).toBe(24 * 60 * 60 * 1000);
    expect(getRefreshLeadMs("kimi")).toBe(5 * 60 * 1000);
    expect(getRefreshLeadMs("kimi-coding")).toBe(5 * 60 * 1000);
    expect(getRefreshLeadMs("antigravity")).toBe(5 * 60 * 1000);
    expect(getRefreshLeadMs("unknown-provider")).toBe(TOKEN_EXPIRY_BUFFER_MS);
    expect(getRefreshLeadMs("openai")).toBe(TOKEN_EXPIRY_BUFFER_MS);
  });
});
