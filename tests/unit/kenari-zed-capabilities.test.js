import { describe, it, expect } from "vite-plus/test";
import { getCapabilitiesForModel } from "../../open-sse/providers/capabilities.js";
import { LIVE_CATALOG_PROVIDERS } from "@/shared/utils/selectableModels.js";

describe("deepseek-v4-1-flash capabilities and Zed live catalog", () => {
  it("reports vision, reasoning, and 1M context for both hyphenated and dotted deepseek-v4.1-flash ids", () => {
    expect(getCapabilitiesForModel("kenari", "deepseek-v4-1-flash")).toMatchObject({
      vision: true,
      reasoning: true,
      contextWindow: 1000000,
    });
    expect(getCapabilitiesForModel("ollama", "deepseek-v4.1-flash")).toMatchObject({
      vision: true,
    });
  });

  it("includes zed alongside cursor, cline, and clinepass in LIVE_CATALOG_PROVIDERS", () => {
    expect(LIVE_CATALOG_PROVIDERS).toEqual(
      expect.arrayContaining(["zed", "cursor", "cline", "clinepass"]),
    );
  });
});
