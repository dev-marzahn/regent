import { describe, expect, it } from "vite-plus/test";
import { getModelQuotaFamily, getModelUpstreamId } from "../../open-sse/config/providerModels.js";
import { getModelInfoCore } from "../../open-sse/services/model.js";

describe("codex auto-review routing", () => {
  it("routes the bare codex-auto-review id to Codex with review quota and verbatim upstream id", async () => {
    await expect(getModelInfoCore("codex-auto-review", {})).resolves.toEqual({
      provider: "codex",
      model: "codex-auto-review",
    });
    expect(getModelQuotaFamily("cx", "codex-auto-review")).toBe("review");
    expect(getModelUpstreamId("cx", "codex-auto-review")).toBe("codex-auto-review");
  });
});
