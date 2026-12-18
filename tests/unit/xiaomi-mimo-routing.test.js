import { describe, it, expect, beforeEach, vi } from "vite-plus/test";

const fetchMock = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const getCookieMock = vi.hoisted(() => vi.fn());
vi.mock("../../open-sse/shared/mimoAccount.js", async (importOriginal) => ({
  ...(await importOriginal()),
  getMimoAccountCookie: (...args) => getCookieMock(...args),
}));

import { XiaomiMimoExecutor } from "../../open-sse/executors/xiaomi-mimo.js";
import { getExecutor } from "../../open-sse/executors/index.js";

const OPENAI_T = {
  runtimeTransport: { format: "openai", baseUrl: "https://api.xiaomimimo.com/v1/chat/completions" },
};
const CLAUDE_T = {
  runtimeTransport: {
    format: "claude",
    baseUrl: "https://api.xiaomimimo.com/anthropic/v1/messages",
  },
};

describe("XiaomiMimoExecutor routing and request shaping", () => {
  let ex;

  beforeEach(() => {
    ex = new XiaomiMimoExecutor();
  });

  it("is registered for xiaomi-mimo and keeps cloud transport for non-account models", () => {
    expect(getExecutor("xiaomi-mimo")).toBeInstanceOf(XiaomiMimoExecutor);
    expect(ex.buildUrl("mimo-v2.5-pro", true, 0, CLAUDE_T)).toBe(CLAUDE_T.runtimeTransport.baseUrl);
    expect(ex.buildUrl("mimo-v2.5-pro", true, 0, OPENAI_T)).toBe(OPENAI_T.runtimeTransport.baseUrl);
    expect(ex.buildUrl("mimo-v2.6-flash", true, 0, OPENAI_T)).toBe(
      OPENAI_T.runtimeTransport.baseUrl,
    );
    expect(ex.buildUrl("mimo-v2.6-pro", true, 0, CLAUDE_T)).toBe(CLAUDE_T.runtimeTransport.baseUrl);
  });

  it("routes v2.6 models with desktop credentials to regional account clusters and handles provider prefix", () => {
    const clusterUrl = (code) =>
      `https://mimo-server-${code}.xiaomimimo.com/api/route/chat/completions`;
    const credsWithToken = { providerSpecificData: { mimoPassToken: "token123" } };

    expect(ex.buildUrl("mimo-v2.6-flash", true, 0, credsWithToken)).toBe(clusterUrl("sgp"));
    expect(ex.buildUrl("xiaomi/mimo-v2.6-flash", true, 0, credsWithToken)).toBe(clusterUrl("sgp"));

    for (const [region, expected] of [
      ["cn", "cn"],
      ["sgp", "sgp"],
      ["SGP", "sgp"],
      ["ams", "ams"],
      ["ru", "ru"],
      ["in", "in"],
      ["eu", "sgp"],
    ]) {
      expect(
        ex.buildUrl("mimo-v2.6-pro", true, 0, {
          providerSpecificData: { region, mimoPassToken: "t" },
        }),
      ).toBe(clusterUrl(expected));
    }
  });

  it("authenticates cloud calls with bearer token and account-route calls with account cookie", async () => {
    const cloudHeaders = ex.buildHeaders({ accessToken: "sk-x" }, true, "u", "mimo-v2.5-pro");
    expect(cloudHeaders.Authorization).toBe("Bearer sk-x");
    expect(cloudHeaders.Cookie).toBeUndefined();

    getCookieMock.mockResolvedValueOnce("serviceToken=abc");
    fetchMock.mockResolvedValueOnce(
      new Response("{}", { status: 200, headers: { "content-type": "application/json" } }),
    );
    await ex.execute({
      model: "mimo-v2.6-flash",
      body: { messages: [{ role: "user", content: "hi" }] },
      stream: false,
      credentials: { accessToken: "sk-x", providerSpecificData: { mimoPassToken: "token123" } },
    });
    const sentHeaders = fetchMock.mock.calls[0][1].headers;
    expect(sentHeaders.Cookie).toBe("serviceToken=abc");
    expect(sentHeaders.Authorization).toBeUndefined();
  });

  it("shapes account-route bodies with multimodal parts, effort normalization, and defaults without touching cloud bodies", () => {
    const creds = { providerSpecificData: { mimoPassToken: "token" } };
    const parts = [
      { type: "image_url", image_url: { url: "data:image/png;base64,xyz" } },
      { type: "text", text: "hi" },
    ];
    expect(
      ex.transformRequest(
        "mimo-v2.6-pro",
        { messages: [{ role: "user", content: parts }] },
        true,
        creds,
      ).messages[0].content,
    ).toEqual(parts);

    for (const effort of ["high", "xhigh"]) {
      const out = ex.transformRequest(
        "mimo-v2.6-pro",
        { messages: [{ role: "user", content: "solve" }], reasoning_effort: effort },
        true,
        creds,
      );
      expect(out.reasoning_effort).toBeUndefined();
      expect(out.output_config).toEqual({ effort: "high" });
    }

    const withTemp = ex.transformRequest(
      "mimo-v2.6-pro",
      { messages: [{ role: "user", content: "hi" }], temperature: 0.2 },
      true,
      creds,
    );
    expect(withTemp.temperature).toBe(0.2);
    expect(withTemp.top_p).toBe(0.95);

    const cloud = ex.transformRequest(
      "mimo-v2.5-pro",
      { messages: [{ role: "user", content: "hi" }] },
      true,
      {},
    );
    expect(cloud.output_config).toBeUndefined();
    expect(cloud.temperature).toBeUndefined();
  });
});
