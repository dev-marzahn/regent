import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { OpenCodeExecutor } from "../../open-sse/executors/opencode.js";

describe("OpenCodeExecutor routing and request normalization", () => {
  const executor = new OpenCodeExecutor();

  it("routes Muse Spark variants to /responses and other models to /chat/completions", async () => {
    await fc.assert(
      fc.property(
        fc.constantFrom(
          "muse-spark-1.2-contributor-free",
          "muse-spark-1.2-contributor-free(xhigh)",
          "muse-spark-1.3-contributor-free",
          "muse-spark-1.4-contributor-free",
          "muse-spark-2.0-contributor-free(xhigh)",
        ),
        (model) => {
          expect(executor.buildUrl(model)).toBe("https://opencode.ai/inference/v1/responses");
        },
      ),
    );

    await fc.assert(
      fc.property(fc.constantFrom("big-pickle", "hy3-free"), (model) => {
        expect(executor.buildUrl(model)).toBe("https://opencode.ai/inference/v1/chat/completions");
      }),
    );
  });

  it("normalizes Chat token and thinking fields only for Responses models", () => {
    const muse = { max_tokens: 4096, reasoning_effort: "high" };
    executor.transformRequest("muse-spark-1.2-contributor-free", muse, true, {});
    expect(muse.max_output_tokens).toBe(4096);
    expect(muse.max_tokens).toBeUndefined();
    expect(muse.reasoning).toEqual({ effort: "high", summary: "auto" });

    const chat = { max_tokens: 4096, reasoning_effort: "high" };
    executor.transformRequest("big-pickle", chat, true, {});
    expect(chat.max_tokens).toBe(4096);
    expect(chat.max_output_tokens).toBeUndefined();
    expect(chat.reasoning_effort).toBe("high");
  });
});
