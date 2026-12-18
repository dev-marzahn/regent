import { describe, it, expect } from "vite-plus/test";
import { DefaultExecutor } from "../../open-sse/executors/default.js";
import { resolveTransport } from "../../open-sse/services/provider.js";
import { PROVIDERS } from "../../open-sse/config/providers.js";
import { getProviderModels } from "../../open-sse/config/providerModels.js";

const MODELS = getProviderModels("kimi").map((m) => m.id);
const urlOf = (transport) =>
  transport.urlSuffix ? `${transport.baseUrl}${transport.urlSuffix}` : transport.baseUrl;

describe("Kimi transport routing and DefaultExecutor", () => {
  it("declares openai, claude, and openai-responses transports on the Kimi host", () => {
    expect(MODELS.length).toBeGreaterThan(0);

    const responses = resolveTransport("kimi", "openai-responses");
    const chat = resolveTransport("kimi", "openai");
    const claude = resolveTransport("kimi", "claude");

    expect(responses?.format).toBe("openai-responses");
    expect(new URL(responses.baseUrl).origin).toBe(new URL(PROVIDERS.kimi.baseUrl).origin);
    expect(new URL(responses.baseUrl).pathname.endsWith("/responses")).toBe(true);
    expect(chat?.format).toBe("openai");
    expect(claude?.format).toBe("claude");
  });

  it("builds the declared endpoint URL for each Kimi model and wire format", () => {
    const executor = new DefaultExecutor("kimi");
    for (const model of MODELS) {
      for (const format of ["openai-responses", "openai", "claude"]) {
        const runtimeTransport = resolveTransport("kimi", format);
        expect(executor.buildUrl(model, true, 0, { runtimeTransport })).toBe(
          urlOf(runtimeTransport),
        );
      }
    }
  });

  it("authenticates Responses requests with Bearer auth and X-Msh identity headers for API key and OAuth", () => {
    const executor = new DefaultExecutor("kimi");
    const runtimeTransport = resolveTransport("kimi", "openai-responses");
    const url = urlOf(runtimeTransport);

    const keyHeaders = executor.buildHeaders(
      { apiKey: "sk-kimi-test", runtimeTransport, providerSpecificData: {} },
      true,
      url,
      MODELS[0],
    );
    expect(keyHeaders.Authorization).toBe("Bearer sk-kimi-test");
    expect(keyHeaders["x-api-key"]).toBeUndefined();
    expect(Object.keys(keyHeaders).some((h) => h.toLowerCase().startsWith("x-msh-"))).toBe(true);

    const oauthHeaders = executor.buildHeaders(
      { accessToken: "tok-test", runtimeTransport, providerSpecificData: {} },
      true,
      url,
      MODELS[0],
    );
    expect(oauthHeaders.Authorization).toBe("Bearer tok-test");
  });
});
