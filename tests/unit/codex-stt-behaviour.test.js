import { describe, expect, it } from "vite-plus/test";
import { handleSttCore } from "../../open-sse/handlers/sttCore.js";
import codex from "../../open-sse/providers/registry/codex.js";

describe("Codex OAuth STT", () => {
  it("rejects API keys rather than sending them as ChatGPT OAuth", async () => {
    const formData = new FormData();
    formData.set("file", new File(["audio"], "audio.wav", { type: "audio/wav" }));
    const result = await handleSttCore({
      provider: "codex",
      model: "transcribe",
      formData,
      credentials: { apiKey: "test-key" },
      sttConfig: codex.sttConfig,
    });
    expect(result.status).toBe(401);
    expect(result.error).toContain("OAuth");
  });
});
