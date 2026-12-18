import { describe, it, expect, vi, afterEach } from "vite-plus/test";
import {
  formatProviderCredentials,
  refreshTokenByProvider,
} from "../../open-sse/services/tokenRefresh.js";

const originalFetch = global.fetch;

describe("xai token refresh", () => {
  afterEach(() => {
    global.fetch = originalFetch;
    vi.restoreAllMocks();
  });

  it("formats xai credentials with apiKey and accessToken", () => {
    const out = formatProviderCredentials(
      "xai",
      { apiKey: "k", accessToken: "t", refreshToken: "r" },
      null,
    );
    expect(out).toEqual({ apiKey: "k", accessToken: "t" });
  });

  it("returns null when refreshToken is missing", async () => {
    const out = await refreshTokenByProvider("xai", { refreshToken: "" }, null);
    expect(out).toBeNull();
  });

  it("returns normalized expiresIn and rotated tokens for xai", async () => {
    global.fetch = vi.fn(async (url) => {
      if (String(url).includes(".well-known/openid-configuration")) {
        return new Response(
          JSON.stringify({
            authorization_endpoint: "https://accounts.x.ai/oauth2/auth",
            token_endpoint: "https://accounts.x.ai/oauth2/token",
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          access_token: "new-access",
          refresh_token: "old-refresh-rotated",
          expires_in: 900,
          id_token: "id-token",
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });

    const out = await refreshTokenByProvider("xai", { refreshToken: "old-refresh" }, null);

    expect(out).toEqual({
      accessToken: "new-access",
      refreshToken: "old-refresh-rotated",
      expiresIn: 900,
      idToken: "id-token",
    });
    expect(out).not.toHaveProperty("expiresAt");
  });
});
