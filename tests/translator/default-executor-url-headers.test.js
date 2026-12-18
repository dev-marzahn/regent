import { describe, expect, it } from "vite-plus/test";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { DefaultExecutor } from "../../open-sse/executors/default.js";

const SPECIALIZED = new Set([
  "antigravity",
  "azure",
  "gemini-cli",
  "github",
  "iflow",
  "qoder",
  "kiro",
  "codex",
  "cursor",
  "vertex",
  "vertex-partner",
  "opencode",
  "opencode-go",
  "grok-web",
  "perplexity-web",
  "ollama-local",
  "commandcode",
  "xiaomi-tokenplan",
  "mimo-free",
]);

const DEFAULT_PROVIDER_IDS = Object.keys(PROVIDERS)
  .filter((p) => !SPECIALIZED.has(p))
  .sort();

const API_KEY_CRED = { apiKey: "sk-test-APIKEY", providerSpecificData: {} };
const OAUTH_CRED = { accessToken: "tok-test-ACCESS", providerSpecificData: {} };
const RICH_CRED = {
  apiKey: "sk-test-APIKEY",
  accessToken: "tok-test-ACCESS",
  providerSpecificData: {
    accountId: "ACC123",
    region: "sgp",
    baseUrl: "https://custom.example.com/v1",
    orgId: "ORG9",
  },
};

describe("DefaultExecutor URL and header contracts", () => {
  it("builds valid URLs for every default-executor provider in stream and non-stream modes", () => {
    for (const pid of DEFAULT_PROVIDER_IDS) {
      const ex = new DefaultExecutor(pid);
      const cred = PROVIDERS[pid].noAuth ? {} : RICH_CRED;
      for (const stream of [true, false]) {
        const url = ex.buildUrl("test-model", stream, 0, cred);
        expect(url, `${pid} stream=${stream}`).toMatch(/^https?:\/\//);
        expect(url).not.toContain("{accountId}");
        if (PROVIDERS[pid].format === "gemini") {
          expect(url).toContain(stream ? ":streamGenerateContent?alt=sse" : ":generateContent");
        }
      }
    }
  });

  it("throws when a provider URL template requires accountId and none is provided", () => {
    const templateProviders = DEFAULT_PROVIDER_IDS.filter((pid) =>
      PROVIDERS[pid].baseUrl?.includes("{accountId}"),
    );
    expect(templateProviders.length).toBeGreaterThan(0);
    for (const pid of templateProviders) {
      const ex = new DefaultExecutor(pid);
      expect(() => ex.buildUrl("test-model", true, 0, { providerSpecificData: {} })).toThrow(
        /accountId/,
      );
    }
  });

  it("builds JSON content-type, streaming Accept and auth headers for every default-executor provider", () => {
    for (const pid of DEFAULT_PROVIDER_IDS) {
      const ex = new DefaultExecutor(pid);
      const noAuth = Boolean(PROVIDERS[pid].noAuth);
      const auth = PROVIDERS[pid].auth;
      const supportsApiKey = noAuth || !auth || auth.combined || Boolean(auth.apiKey);
      const supportsOAuth = noAuth || !auth || auth.combined || Boolean(auth.oauth);

      if (supportsApiKey) {
        const apiHeaders = ex.buildHeaders(noAuth ? {} : API_KEY_CRED, true);
        const nonStreamHeaders = ex.buildHeaders(noAuth ? {} : API_KEY_CRED, false);
        expect(apiHeaders["Content-Type"]).toBe("application/json");
        expect(apiHeaders["Accept"]).toBe("text/event-stream");
        expect(nonStreamHeaders["Accept"]).not.toBe("text/event-stream");
        if (!noAuth) expect(JSON.stringify(apiHeaders)).toContain("sk-test-APIKEY");
      }

      if (supportsOAuth) {
        const oauthHeaders = ex.buildHeaders(noAuth ? {} : OAUTH_CRED, true);
        expect(oauthHeaders["Content-Type"]).toBe("application/json");
        expect(oauthHeaders["Accept"]).toBe("text/event-stream");
        if (!noAuth) expect(JSON.stringify(oauthHeaders)).toContain("tok-test-ACCESS");
      }
    }
  });

  it("applies custom provider header hooks and compatible-node URL/header rules", () => {
    for (const baseUrl of ["https://custom.example.com/v1", "https://custom.example.com/v1/"]) {
      for (const isResponses of [false, true]) {
        const id = isResponses
          ? "openai-compatible-responses-test"
          : "openai-compatible-chat-test";
        const ex = new DefaultExecutor(id);
        const url = ex.buildUrl("m", true, 0, {
          apiKey: "sk-x",
          providerSpecificData: { baseUrl },
        });
        expect(url).toBe(
          `https://custom.example.com/v1${isResponses ? "/responses" : "/chat/completions"}`,
        );
      }
    }

    const kilocode = new DefaultExecutor("kilocode");
    const kiloHeaders = kilocode.buildHeaders(RICH_CRED, true);
    expect(kiloHeaders["X-Kilocode-OrganizationID"]).toBe("ORG9");

    const muse = new DefaultExecutor("muse");
    expect(muse.buildHeaders(OAUTH_CRED, true)["x-api-version"]).toBe("1.0.0");
    expect(muse.buildHeaders(API_KEY_CRED, true)["x-api-version"]).toBeUndefined();
  });
});
