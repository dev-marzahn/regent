import { describe, expect, it } from "vite-plus/test";

import { applyThinking } from "../../open-sse/translator/concerns/thinkingUnified.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";


const providers = ["glm", "glm-cn"];

describe("GLM-5.4 capabilities", () => {
  it.each(providers)("%s/glm-5.4 has a 1M window and 128K output", (provider) => {
    const caps = getCapabilitiesForModel(provider, "glm-5.4");
    expect(caps.contextWindow).toBe(1000000);
    expect(caps.maxOutput).toBe(128000);
  });

  it.each(providers)("%s/glm-5.4 cannot disable thinking and supports reasoning_effort", (provider) => {
    const caps = getCapabilitiesForModel(provider, "glm-5.4");
    expect(caps.thinkingFormat).toBe("zai");
    expect(caps.thinkingCanDisable).toBe(false);
    expect(caps.thinkingEffortSupported).toBe(true);
  });

  it.each([
    ["reasoning_effort: none", { reasoning_effort: "none" }],
    ["thinking.type: disabled", { thinking: { type: "disabled" } }],
  ])("%s leaves thinking enabled rather than disabling it", (_label, seed) => {
    const body = structuredClone(seed);
    applyThinking("claude", "glm-5.4", body, "glm");
    expect(body.enable_thinking).toBeUndefined();
    expect(body.thinking?.type).not.toBe("disabled");
  });

  it.each(providers)("%s/glm-5.4 accepts image, video and document input", (provider) => {
    const caps = getCapabilitiesForModel(provider, "glm-5.4");
    expect(caps.vision).toBe(true);
    expect(caps.videoInput).toBe(true);
    expect(caps.pdf).toBe(true);
  });

  it("does not change the GLM-5 catch-all", () => {
    const caps = getCapabilitiesForModel("glm", "glm-5");
    expect(caps.contextWindow).toBe(200000);
    expect(caps.thinkingCanDisable).toBe(true);
  });
});
