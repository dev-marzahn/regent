import { describe, expect, it } from "vite-plus/test";
import { getModelSupportedFormats } from "../../open-sse/config/providerModels.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { parseModel, resolveProviderAlias } from "../../open-sse/services/model.js";
import { resolveTransport } from "../../open-sse/services/provider.js";

describe("deeprelay transport and alias routing", () => {
  it.each([
    ["openai", "https://api.deeprelay.ai/v1/chat/completions"],
    ["claude", "https://api.deeprelay.ai/v1/messages"],
    ["openai-responses", "https://api.deeprelay.ai/v1/responses"],
  ])("resolves %s lane to %s", (format, baseUrl) => {
    expect(resolveTransport("deeprelay", format).baseUrl).toBe(baseUrl);
  });

  it("leaves lane selection open and resolves thinking shape from model family", () => {
    expect(getModelSupportedFormats("deeprelay", "deepseek-v4.1-flash")).toBeFalsy();
    expect(getCapabilitiesForModel("deeprelay", "deepseek-v4.1-flash").thinkingFormat).toBe(
      "deepseek",
    );
  });

  it("routes dr and relay aliases to deeprelay", () => {
    expect(resolveProviderAlias("dr")).toBe("deeprelay");
    expect(resolveProviderAlias("relay")).toBe("deeprelay");
    expect(parseModel("dr/deepseek-v4.1-flash")).toEqual({
      provider: "deeprelay",
      model: "deepseek-v4.1-flash",
      isAlias: false,
      providerAlias: "dr",
    });
  });
});
