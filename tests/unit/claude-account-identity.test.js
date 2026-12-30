import { describe, it, expect, vi, afterEach, beforeEach } from "vite-plus/test";

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: fetchMock,
}));

import { ensureClaudeAccountId } from "../../open-sse/utils/claudeAccountId.js";
import { finalizeClaudeRequest } from "../../open-sse/utils/claudeCodeRequest.js";

const ACCOUNT_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const ACCOUNT_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

const profileOf = (uuid) => new Response(JSON.stringify({ account: { uuid } }), { status: 200 });
const profileFailure = () => new Response("{}", { status: 401 });

const credentialsFor = (connectionId, token, reconnectEpoch) => ({
  connectionId,
  accessToken: `sk-ant-oat01-${token}`,
  providerSpecificData: { reconnectEpoch },
});

const request = {
  model: "claude-opus-5-5",
  messages: [{ role: "user", content: "Hello Claude Code world!" }],
};

const accountUuidSent = (credentials) =>
  JSON.parse(finalizeClaudeRequest(request, "claude", "claude", credentials).metadata.user_id)
    .account_uuid;

describe("Claude account identity across reconnects", () => {
  beforeEach(() => {
    fetchMock.mockReset();
  });

  it("sends the account uuid of the account the connection was reconnected to", async () => {
    const before = credentialsFor("conn-reconnect-new-account", "first", "epoch-1");
    fetchMock.mockResolvedValueOnce(profileOf(ACCOUNT_A));
    await ensureClaudeAccountId(before);
    expect(accountUuidSent(before)).toBe(ACCOUNT_A);

    const after = credentialsFor("conn-reconnect-new-account", "second", "epoch-2");
    fetchMock.mockResolvedValueOnce(profileOf(ACCOUNT_B));
    await ensureClaudeAccountId(after);
    expect(accountUuidSent(after)).toBe(ACCOUNT_B);
  });

  it("never sends the previous account uuid when the lookup after a reconnect fails", async () => {
    const before = credentialsFor("conn-reconnect-lookup-fails", "first", "epoch-1");
    fetchMock.mockResolvedValueOnce(profileOf(ACCOUNT_A));
    await ensureClaudeAccountId(before);

    const after = credentialsFor("conn-reconnect-lookup-fails", "second", "epoch-2");
    fetchMock.mockResolvedValueOnce(profileFailure());
    await ensureClaudeAccountId(after);
    expect(accountUuidSent(after)).not.toBe(ACCOUNT_A);
    expect(accountUuidSent(after)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("keeps the cached account uuid across a token refresh of the same login", async () => {
    const first = credentialsFor("conn-token-refresh", "first", "epoch-1");
    fetchMock.mockResolvedValueOnce(profileOf(ACCOUNT_A));
    await ensureClaudeAccountId(first);

    const refreshed = credentialsFor("conn-token-refresh", "refreshed", "epoch-1");
    await ensureClaudeAccountId(refreshed);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(accountUuidSent(refreshed)).toBe(ACCOUNT_A);
  });
});

describe("Claude account lookup", () => {
  const MINUTE_MS = 60 * 1000;
  const HOUR_MS = 60 * MINUTE_MS;

  beforeEach(() => {
    fetchMock.mockReset();
    vi.useFakeTimers({ toFake: ["Date"] });
  });

  afterEach(() => vi.useRealTimers());

  it("goes through the connection's proxy, once for parallel requests", async () => {
    const credentials = credentialsFor("conn-parallel", "token");
    const proxyOptions = { proxyUrl: "http://proxy.example:8080" };
    fetchMock.mockImplementation(async () => profileOf(ACCOUNT_A));

    await Promise.all([1, 2, 3].map(() => ensureClaudeAccountId(credentials, proxyOptions)));

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.lastCall[2]).toBe(proxyOptions);
    expect(accountUuidSent(credentials)).toBe(ACCOUNT_A);
  });

  it("is repeated 12 hours after a success and keeps the id when that one fails", async () => {
    const credentials = credentialsFor("conn-expiry", "token");
    fetchMock.mockResolvedValueOnce(profileOf(ACCOUNT_A));
    await ensureClaudeAccountId(credentials);

    vi.advanceTimersByTime(12 * HOUR_MS - 1);
    await ensureClaudeAccountId(credentials);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    fetchMock.mockResolvedValueOnce(profileFailure());
    await ensureClaudeAccountId(credentials);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(accountUuidSent(credentials)).toBe(ACCOUNT_A);
  });

  it.each([
    ["times out", async () => Promise.reject(new DOMException("timed out", "TimeoutError"))],
    ["is refused", async () => Promise.reject(new Error("ECONNREFUSED"))],
    ["answers with an error", async () => profileFailure()],
    ["answers with broken JSON", async () => new Response('{"account":')],
    ["answers with null", async () => new Response("null")],
    ["answers with no valid account id", async () => profileOf("not-an-id")],
  ])("changes nothing when it %s, and is repeated after 5 minutes", async (failure, answer) => {
    const credentials = credentialsFor(`conn-${failure}`, "token");
    const withoutLookup = finalizeClaudeRequest(request, "claude", "claude", credentials);
    fetchMock.mockImplementation(answer);

    await ensureClaudeAccountId(credentials);
    expect(accountUuidSent(credentials)).toBe(
      JSON.parse(withoutLookup.metadata.user_id).account_uuid,
    );

    vi.advanceTimersByTime(5 * MINUTE_MS - 1);
    await ensureClaudeAccountId(credentials);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(1);
    await ensureClaudeAccountId(credentials);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
