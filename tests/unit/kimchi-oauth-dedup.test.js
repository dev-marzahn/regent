import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { serverCallbacks } = vi.hoisted(() => ({ serverCallbacks: [] }));

vi.mock("../../src/lib/oauth/utils/server.js", () => ({
  startLocalServer: vi.fn(async (onCallback) => {
    const close = vi.fn();
    serverCallbacks.push({ onCallback, close });
    return { port: 4321, close };
  }),
}));

import {
  KimchiService,
  buildKimchiAuthUrl,
  getResolvedSession,
} from "../../src/lib/oauth/services/kimchi.js";
import {
  createProviderConnection,
  deleteProviderConnectionsByProvider,
  getProviderConnections,
} from "../../src/lib/db/repos/connectionsRepo.js";

describe("KimchiService OAuth callback and token validation", () => {
  beforeEach(() => {
    serverCallbacks.length = 0;
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("builds the cli-auth URL with encoded callback and state", () => {
    const parsed = new URL(buildKimchiAuthUrl("http://127.0.0.1:4321/callback", "abc123"));
    expect(parsed.origin).toBe("https://app.kimchi.dev");
    expect(parsed.pathname).toBe("/cli-auth");
    expect(parsed.searchParams.get("callback")).toBe("http://127.0.0.1:4321/callback");
    expect(parsed.searchParams.get("state")).toBe("abc123");
  });

  it("rejects callbacks with mismatched state, missing token, or upstream error", async () => {
    const service = new KimchiService();

    const mismatch = await service.startLogin();
    serverCallbacks.at(-1).onCallback({ token: "castai_v1_x", state: "wrong" });
    expect(await mismatch.result).toEqual({
      error: "This request isn't valid. Please restart the Kimchi login flow.",
    });

    const noToken = await service.startLogin();
    serverCallbacks.at(-1).onCallback({ state: noToken.state });
    expect(await noToken.result).toEqual({
      error: "No token was returned by the Kimchi authentication server",
    });

    const errored = await service.startLogin();
    serverCallbacks.at(-1).onCallback({
      error: "access_denied",
      error_description: "User cancelled",
    });
    expect(await errored.result).toEqual({ error: "User cancelled" });
  });

  it("accepts a matching state callback with a valid token and stores the resolved session", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("{}", { status: 200 }));
    const service = new KimchiService();
    const login = await service.startLogin();
    expect(getResolvedSession(login.state)).toBeNull();
    serverCallbacks.at(-1).onCallback({ token: "castai_v1_ok", state: login.state });
    expect(await login.result).toEqual({ token: "castai_v1_ok" });
    expect(getResolvedSession(login.state)).toEqual({ token: "castai_v1_ok" });
  });

  it.each([
    [200, { valid: true }],
    [401, { valid: false, error: "Kimchi token invalid or expired" }],
    [403, { valid: false, error: "Kimchi token lacks required scope" }],
    [500, { valid: true }],
  ])("maps validation HTTP %i to %o", async (status, expected) => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(new Response("", { status }));
    const service = new KimchiService();
    expect(await service.validateToken("tok-1")).toEqual(expected);
  });

  it("fails open when validateToken encounters a network error", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("ECONNRESET"));
    const service = new KimchiService();
    expect(await service.validateToken("tok-net")).toEqual({ valid: true });
  });
});

describe("createProviderConnection OAuth email+username deduplication", () => {
  const provider = "kimchi";

  beforeEach(async () => {
    await deleteProviderConnectionsByProvider(provider);
  });

  afterEach(async () => {
    await deleteProviderConnectionsByProvider(provider);
  });

  it("keeps distinct rows for different emails and for same email across different IdP usernames", async () => {
    const google = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "x@y.com",
      accessToken: "tok-google",
      providerSpecificData: { username: "google-oauth2|123" },
    });
    const hf = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "x@y.com",
      accessToken: "tok-hf",
      providerSpecificData: { username: "huggingface|456" },
    });
    const other = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "z@y.com",
      accessToken: "tok-other",
      providerSpecificData: { username: "google-oauth2|789" },
    });

    expect(hf.id).not.toBe(google.id);
    expect(other.id).not.toBe(google.id);
    const rows = await getProviderConnections({ provider });
    expect(rows).toHaveLength(3);
  });

  it("deduplicates same email and same username in place", async () => {
    const first = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "x@y.com",
      accessToken: "tok-old",
      providerSpecificData: { username: "google-oauth2|123" },
    });
    const updated = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "x@y.com",
      accessToken: "tok-new",
      providerSpecificData: { username: "google-oauth2|123" },
    });

    expect(updated.id).toBe(first.id);
    expect(updated.accessToken).toBe("tok-new");
    const rows = await getProviderConnections({ provider });
    expect(rows).toHaveLength(1);
  });

  it("deduplicates legacy bare-email rows with each other without colliding with username-tagged rows", async () => {
    const legacy = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "legacy@y.com",
      accessToken: "tok-1",
      providerSpecificData: {},
    });
    const legacyRelogin = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "legacy@y.com",
      accessToken: "tok-2",
      providerSpecificData: {},
    });
    expect(legacyRelogin.id).toBe(legacy.id);

    const tagged = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "legacy@y.com",
      accessToken: "tok-3",
      providerSpecificData: { username: "google-oauth2|123" },
    });
    expect(tagged.id).not.toBe(legacy.id);

    const taggedFirst = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "tagged@y.com",
      accessToken: "tok-4",
      providerSpecificData: { username: "google-oauth2|999" },
    });
    const bareIncoming = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "tagged@y.com",
      accessToken: "tok-5",
      providerSpecificData: {},
    });
    expect(bareIncoming.id).not.toBe(taggedFirst.id);
  });

  it("deduplicates workspace connections by chatgptAccountId", async () => {
    const ws1 = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "a@b.com",
      accessToken: "tok-ws1",
      providerSpecificData: { chatgptAccountId: "ws1" },
    });
    const ws1Dup = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "a@b.com",
      accessToken: "tok-ws1-new",
      providerSpecificData: { chatgptAccountId: "ws1" },
    });
    const ws2 = await createProviderConnection({
      provider,
      authType: "oauth",
      email: "a@b.com",
      accessToken: "tok-ws2",
      providerSpecificData: { chatgptAccountId: "ws2" },
    });

    expect(ws1Dup.id).toBe(ws1.id);
    expect(ws2.id).not.toBe(ws1.id);
  });
});
