import { afterEach, expect, it, vi } from "vite-plus/test";
import consoleAuth from "@/lib/oauth/providers/opencode-console.js";
import { refreshOpencodeToken } from "../../open-sse/services/tokenRefresh/providers.js";
import { getExecutor } from "../../open-sse/executors/index.js";

const proxyFetch = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", async (importOriginal) => ({
  ...(await importOriginal()),
  proxyAwareFetch: proxyFetch,
}));

const { config } = consoleAuth;
afterEach(() => {
  vi.unstubAllGlobals();
  proxyFetch.mockReset();
});

it("keeps the organization the grant names when the organization list is unavailable", async () => {
  vi.stubGlobal("fetch", async (url) => {
    if (url === config.tokenUrl)
      return Response.json({
        access_token: "demo",
        refresh_token: "demo-refresh",
        org_id: "org-1",
      });
    return new Response(null, { status: 503 });
  });
  const result = await consoleAuth.pollToken(config, "device");
  expect(consoleAuth.mapTokens(result.data).providerSpecificData).toMatchObject({
    orgId: "org-1",
  });
});

it.each(["opencode-go", "opencode-zen"])(
  "refreshes %s retries through the shared Console refresh and keeps the organization",
  async (provider) => {
    const network = vi.fn(async () =>
      Response.json({
        access_token: "new",
        refresh_token: "next",
        expires_in: 3600,
        org_id: "org-1",
      }),
    );
    vi.stubGlobal("fetch", network);
    proxyFetch.mockRejectedValue(Error("refresh must not use the proxy-aware grant path"));
    const executor = getExecutor(provider);
    const credentials = { refreshToken: `${provider}-retry-refresh` };
    const [first, second] = await Promise.all([
      executor.refreshCredentials(credentials),
      executor.refreshCredentials(credentials),
    ]);
    expect(first).toMatchObject({
      accessToken: "new",
      refreshToken: "next",
      providerSpecificData: { orgId: "org-1" },
    });
    expect(second).toEqual(first);
    expect(network).toHaveBeenCalledOnce();
    expect(proxyFetch).not.toHaveBeenCalled();
  },
);

it("does not echo upstream device sign-in errors", async () => {
  vi.stubGlobal("fetch", async () => new Response("secret", { status: 403 }));
  await expect(consoleAuth.requestDeviceCode(config)).rejects.toThrow(
    /^OpenCode device sign-in failed \(HTTP 403\)$/,
  );
});

it("exchanges a device code and keeps the selected organization even when it sorts last", async () => {
  vi.stubGlobal("fetch", async (url, init) => {
    if (url === config.deviceCodeUrl) {
      expect(JSON.parse(init.body)).toEqual({
        client_id: "opencode-cli",
        supports_org_scope: true,
      });
      return Response.json({
        device_code: "device",
        verification_uri: "verify",
        user_code: "demo",
      });
    }
    if (url === config.tokenUrl) {
      expect(JSON.parse(init.body).device_code).toBe("device");
      return Response.json({ access_token: "demo", refresh_token: "demo-refresh", org_id: "b" });
    }
    expect(init.headers.Authorization).toBe("Bearer demo");
    if (url === `${config.server}/api/user`)
      return Response.json({ id: "user", email: "demo@example.invalid" });
    if (url === `${config.server}/api/orgs`)
      return Response.json([
        { id: "a", name: "Alpha" },
        { id: "b", name: "Beta" },
      ]);
    throw Error("unexpected endpoint");
  });
  const code = await consoleAuth.requestDeviceCode(config);
  expect(code.verification_uri_complete).toBe("https://opencode.ai/console/verify");
  const result = await consoleAuth.pollToken(config, code.device_code);
  expect(consoleAuth.mapTokens(result.data)).toMatchObject({
    accessToken: "demo",
    refreshToken: "demo-refresh",
    email: "demo@example.invalid",
    providerSpecificData: { accountId: "user", orgId: "b", orgName: "Beta" },
  });
});

it("distinguishes a pending approval from a broken poll or a missing token", async () => {
  const network = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ error: "authorization_pending" }, { status: 400 }))
    .mockRejectedValueOnce(Error("offline"))
    .mockResolvedValueOnce(Response.json({}));
  vi.stubGlobal("fetch", network);
  for (const error of ["authorization_pending", "poll_failed", "no_access_token"]) {
    expect((await consoleAuth.pollToken(config, "device")).data.error).toBe(error);
  }
});

it("reports poll failures with safe codes and no upstream text", async () => {
  const network = vi
    .fn()
    .mockResolvedValueOnce(
      Response.json(
        { error: "access_denied", error_description: "echoed device SECRET-MARKER" },
        { status: 400 },
      ),
    )
    .mockResolvedValueOnce(Response.json({ error: "weird SECRET-MARKER error" }, { status: 500 }))
    .mockRejectedValueOnce(Error("connect ECONNREFUSED SECRET-MARKER"));
  vi.stubGlobal("fetch", network);
  const outcomes = [];
  for (let attempt = 0; attempt < 3; attempt += 1) {
    outcomes.push((await consoleAuth.pollToken(config, "device")).data);
  }
  expect(outcomes.map((data) => data.error)).toEqual(["access_denied", "HTTP 500", "poll_failed"]);
  expect(JSON.stringify(outcomes)).not.toContain("SECRET-MARKER");
});

it("keeps the previous refresh token when omitted and distinguishes revocation from transient failure", async () => {
  const network = vi
    .fn()
    .mockResolvedValueOnce(Response.json({ access_token: "new", org_id: "a" }))
    .mockResolvedValueOnce(Response.json({ error: "invalid_grant" }, { status: 400 }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }));
  vi.stubGlobal("fetch", network);
  expect(await refreshOpencodeToken("previous")).toMatchObject({
    accessToken: "new",
    refreshToken: "previous",
    providerSpecificData: { orgId: "a" },
  });
  expect(await refreshOpencodeToken("revoked")).toEqual({ error: "invalid_grant" });
  expect(await refreshOpencodeToken("transient")).toBeNull();
});
