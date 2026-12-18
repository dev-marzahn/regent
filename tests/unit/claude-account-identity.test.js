import { describe, it, expect, vi, beforeEach } from "vite-plus/test";

const fetchMock = vi.hoisted(() => vi.fn());

vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: fetchMock,
}));

import { ensureClaudeAccountIdentity } from "../../open-sse/utils/claudeIdentity.js";
import { finalizeClaudeRequest } from "../../open-sse/utils/claudeCloaking.js";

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
    await ensureClaudeAccountIdentity(before);
    expect(accountUuidSent(before)).toBe(ACCOUNT_A);

    const after = credentialsFor("conn-reconnect-new-account", "second", "epoch-2");
    fetchMock.mockResolvedValueOnce(profileOf(ACCOUNT_B));
    await ensureClaudeAccountIdentity(after);
    expect(accountUuidSent(after)).toBe(ACCOUNT_B);
  });

  it("never sends the previous account uuid when the lookup after a reconnect fails", async () => {
    const before = credentialsFor("conn-reconnect-lookup-fails", "first", "epoch-1");
    fetchMock.mockResolvedValueOnce(profileOf(ACCOUNT_A));
    await ensureClaudeAccountIdentity(before);

    const after = credentialsFor("conn-reconnect-lookup-fails", "second", "epoch-2");
    fetchMock.mockResolvedValueOnce(profileFailure());
    await ensureClaudeAccountIdentity(after);
    expect(accountUuidSent(after)).not.toBe(ACCOUNT_A);
    expect(accountUuidSent(after)).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("keeps the cached account uuid across a token refresh of the same login", async () => {
    const first = credentialsFor("conn-token-refresh", "first", "epoch-1");
    fetchMock.mockResolvedValueOnce(profileOf(ACCOUNT_A));
    await ensureClaudeAccountIdentity(first);

    const refreshed = credentialsFor("conn-token-refresh", "refreshed", "epoch-1");
    await ensureClaudeAccountIdentity(refreshed);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(accountUuidSent(refreshed)).toBe(ACCOUNT_A);
  });
});
