import { describe, expect, it } from "vite-plus/test";
import { toProviderConnectionResponse } from "../../src/lib/providerConnectionResponse.js";

const dpopJwk = { kty: "EC", crv: "P-256", x: "x", y: "y", d: "DPOP-PRIVATE-SECRET" };

const connections = {
  "google-ai-plan": {
    accessToken: "GAP-ACCESS-SECRET",
    refreshToken: "GAP-REFRESH-SECRET",
    providerSpecificData: { sub: "1", dpopJwk, dpopNonce: "nonce" },
  },
  chatgpt: {
    accessToken: "CGT-ACCESS-SECRET",
    refreshToken: "CGT-REFRESH-SECRET",
    idToken: "CGT-ID-SECRET",
    providerSpecificData: { clientId: "oaiapp_demo", scopes: ["openid"] },
  },
  cursor: {
    accessToken: "CURSOR-ACCESS-SECRET",
    refreshToken: "session_rt_CURSOR-REFRESH-SECRET",
    providerSpecificData: { machineId: "m", dpopJwk, tokenType: "DPoP" },
  },
  "opendesign-go": {
    accessToken: "OD-RUNTIME-SECRET",
    providerSpecificData: { authMethod: "oauth", opendesignControlKey: "OD-CONTROL-SECRET", opendesignWorkspaceId: "w" },
  },
};

describe("connection responses for providers added in the 0.6.3 sync", () => {
  it.each(Object.entries(connections))("leaks no %s token or key", (provider, connection) => {
    const text = JSON.stringify(toProviderConnectionResponse({ id: "c1", provider, authType: "oauth", ...connection }));
    expect(text).not.toMatch(/SECRET/u);
    expect(text).toContain(`"provider":"${provider}"`);
  });
});
