import { describe, it, expect, vi, beforeEach, afterEach } from "vite-plus/test";
import * as fc from "fast-check";

const { proxyAwareFetch } = vi.hoisted(() => ({
  proxyAwareFetch: vi.fn(),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch }));

import { refreshKiroToken } from "../../open-sse/services/tokenRefresh.js";
import { resolveKiroModels, clearKiroModelCache } from "../../open-sse/services/kiroModels.js";

const originalFetch = global.fetch;

function okJson(body) {
  return {
    ok: true,
    status: 200,
    json: () => Promise.resolve(body),
    text: () => Promise.resolve(JSON.stringify(body)),
  };
}

const NAMED_HOSTILE_REGIONS = [
  "x.attacker.tld#",
  "evil.example/",
  "us-east-1.attacker.tld",
  "a@attacker.tld",
];

const hostileRegionArb = fc
  .tuple(
    fc.stringMatching(/^[a-z0-9-]{1,10}$/),
    fc.constantFrom("#", "/", "@", ".", " ", "?"),
    fc.stringMatching(/^[a-z0-9.-]{1,12}$/),
  )
  .map(([a, sep, b]) => `${a}${sep}${b}`);

const VALID_AWS_REGIONS = ["us-east-1", "us-west-2", "eu-west-1", "ap-northeast-1"];
let tokenSeq = 0;

describe("Kiro region host validation", () => {
  beforeEach(() => {
    proxyAwareFetch.mockReset();
    clearKiroModelCache();
  });

  afterEach(() => {
    global.fetch = originalFetch;
  });

  it("keeps IDC token refresh on default AWS host for any malformed region", async () => {
    await fc.assert(
      fc.asyncProperty(hostileRegionArb, async (region) => {
        proxyAwareFetch.mockReset();
        proxyAwareFetch.mockResolvedValue(
          okJson({
            accessToken: "a",
            refreshToken: "r",
            expiresIn: 3600,
            profileArn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/ABC",
          }),
        );

        await refreshKiroToken({
          refreshToken: `refresh-${++tokenSeq}`,
          providerSpecificData: { authMethod: "idc", clientId: "cid", clientSecret: "secret", region },
        });

        expect(proxyAwareFetch).toHaveBeenCalledTimes(1);
        expect(new URL(proxyAwareFetch.mock.calls[0][0]).hostname).toBe("oidc.us-east-1.amazonaws.com");
      }),
      { numRuns: 20, examples: NAMED_HOSTILE_REGIONS.map((region) => [region]) },
    );
  });

  it("uses well-formed AWS regions for IDC token refresh", async () => {
    for (const region of VALID_AWS_REGIONS) {
      proxyAwareFetch.mockReset();
      proxyAwareFetch.mockResolvedValue(
        okJson({
          accessToken: "a",
          refreshToken: "r",
          expiresIn: 3600,
          profileArn: "arn:aws:codewhisperer:us-east-1:123456789012:profile/ABC",
        }),
      );

      await refreshKiroToken({
        refreshToken: `refresh-${++tokenSeq}`,
        providerSpecificData: { authMethod: "idc", clientId: "cid", clientSecret: "secret", region },
      });

      expect(new URL(proxyAwareFetch.mock.calls[0][0]).hostname, region).toBe(
        `oidc.${region}.amazonaws.com`,
      );
    }
  });

  it("keeps model catalog fetch on default AWS host for any malformed profileArn region", async () => {
    await fc.assert(
      fc.asyncProperty(hostileRegionArb, async (region) => {
        const fetchMock = vi.fn().mockResolvedValue(okJson({ models: [] }));
        global.fetch = fetchMock;
        clearKiroModelCache();

        await resolveKiroModels({
          accessToken: "token",
          providerSpecificData: { profileArn: `arn:aws:codewhisperer:${region}:123456789012:profile/ABC` },
        });

        expect(fetchMock).toHaveBeenCalled();
        expect(new URL(fetchMock.mock.calls[0][0]).hostname).toBe("q.us-east-1.amazonaws.com");
      }),
      { numRuns: 20, examples: NAMED_HOSTILE_REGIONS.map((region) => [region]) },
    );
  });
});
