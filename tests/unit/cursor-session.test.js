import { describe, expect, it, vi } from "vite-plus/test";
import { generateDpopKey } from "../../open-sse/utils/dpop.js";
import { buildCursorHeaders } from "../../open-sse/utils/cursorChecksum.js";
import {
  cursorConnectTrailerError,
  cursorSessionNeedsRefresh,
  refreshCursorSession,
} from "../../open-sse/utils/cursorSession.js";

describe("cursor session", () => {
  it("refuses to send an encrypted blob as the bearer token", () => {
    expect(() => buildCursorHeaders("cursor-safe-storage:v1:opaque", "machine")).toThrow(/cursor-safe-storage/);
  });

  it("refreshes a session_rt_ login with a DPoP proof and no access-token hash", async () => {
    const dpopJwk = await generateDpopKey();
    const fetchImpl = vi.fn(async (_url, init) => {
      const proof = init.headers.DPoP;
      const claims = JSON.parse(Buffer.from(proof.split(".")[1], "base64url").toString("utf8"));
      expect(init.method).toBe("POST");
      expect(JSON.parse(init.body)).toEqual({
        grant_type: "refresh_token",
        refresh_token: "session_rt_refresh",
      });
      expect(claims).toMatchObject({ htm: "POST", htu: "https://api2.cursor.sh/oauth/token" });
      expect(claims.ath).toBeUndefined();
      return {
        ok: true,
        status: 200,
        json: async () => ({ access_token: "a.b.c", refresh_token: "session_rt_next", expires_in: 120, token_type: "DPoP" }),
      };
    });

    const refreshed = await refreshCursorSession({
      refreshToken: "session_rt_refresh",
      dpopJwk,
      fetchImpl,
      nowMs: 1_700_000_000_000,
    });
    expect(refreshed).toMatchObject({
      accessToken: "a.b.c",
      refreshToken: "session_rt_next",
      expiresIn: 120,
      tokenType: "DPoP",
    });
  });

  it("asks for a refresh when the JWT is inside the lead window", () => {
    const exp = Math.floor(Date.now() / 1000) + 30;
    const header = Buffer.from(JSON.stringify({ alg: "none" })).toString("base64url");
    const payload = Buffer.from(JSON.stringify({ exp })).toString("base64url");
    const credentials = {
      accessToken: `${header}.${payload}.sig`,
      refreshToken: "session_rt_refresh",
      providerSpecificData: { dpopJwk: { kty: "EC", crv: "P-256", x: "x", y: "y", d: "d" } },
    };
    expect(cursorSessionNeedsRefresh(credentials)).toBe(true);
    credentials.accessToken = `${header}.${Buffer.from(JSON.stringify({ exp: exp + 3600 })).toString("base64url")}.sig`;
    expect(cursorSessionNeedsRefresh(credentials)).toBe(false);
  });

  it("reads a Connect auth trailer instead of treating it as an empty turn", () => {
    const body = JSON.stringify({
      error: {
        code: "unauthenticated",
        message: "Error",
        details: [{
          debug: {
            error: "ERROR_NOT_LOGGED_IN",
            details: { title: "Authentication error", detail: "If you are logged in, try logging out and back in." },
          },
        }],
      },
    });
    const error = cursorConnectTrailerError(Buffer.from(body));
    expect(error.status).toBe(401);
    expect(error.message).toContain("ERROR_NOT_LOGGED_IN");
    expect(error.message).toContain("try logging out and back in");
  });
});
