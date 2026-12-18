import { describe, it, expect } from "vite-plus/test";
import REGISTRY from "../../open-sse/providers/registry/index.js";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";

describe("Kiro claude-opus-5.5 registration and capabilities", () => {
  it("lists claude-opus-5.5 variants and claude-opus-5 in the Kiro registry", () => {
    const kiro = REGISTRY.find((p) => p.id === "kiro");
    const ids = (kiro?.models || []).map((m) => m.id);
    expect(ids).toEqual(
      expect.arrayContaining([
        "claude-opus-5.5",
        "claude-opus-5.5-thinking",
        "claude-opus-5.5-agentic",
        "claude-opus-5.5-thinking-agentic",
        "claude-opus-5",
      ]),
    );
  });

  it("reports vision, reasoning, 1M context, and 128k maxOutput for claude-opus-5.5 variants", () => {
    expect(getCapabilitiesForModel("kiro", "claude-opus-5.5")).toMatchObject({
      vision: true,
      reasoning: true,
      contextWindow: 1000000,
      maxOutput: 128000,
    });
    expect(getCapabilitiesForModel("kiro", "claude-opus-5.5-thinking")).toMatchObject({
      vision: true,
      reasoning: true,
      contextWindow: 1000000,
    });
    expect(getCapabilitiesForModel("kiro", "claude-opus-5").contextWindow).toBe(1000000);
  });
});
