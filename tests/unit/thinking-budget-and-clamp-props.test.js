import { describe, expect, it } from "vite-plus/test";
import * as fc from "fast-check";
import { budgetToLevel, EFFORT_LEVELS } from "../../open-sse/translator/concerns/thinking.js";
import { applyThinking } from "../../open-sse/translator/concerns/thinkingUnified.js";
import { FORMATS } from "../../open-sse/translator/formats.js";

describe("budgetToLevel tier thresholds", () => {
  it("maps budgets above 80384 to max and budgets in [28673, 80384] to xhigh", async () => {
    expect(budgetToLevel(80384)).toBe("xhigh");
    expect(budgetToLevel(80385)).toBe("max");

    await fc.assert(
      fc.property(fc.integer({ min: 80385, max: 500000 }), (budget) => {
        expect(budgetToLevel(budget)).toBe("max");
      }),
    );

    await fc.assert(
      fc.property(fc.integer({ min: 28673, max: 80384 }), (budget) => {
        expect(budgetToLevel(budget)).toBe("xhigh");
      }),
    );
  });

  it("is monotonically non-decreasing across positive budgets", async () => {
    await fc.assert(
      fc.property(
        fc.integer({ min: 1, max: 200000 }),
        fc.integer({ min: 1, max: 200000 }),
        (a, b) => {
          const lo = Math.min(a, b);
          const hi = Math.max(a, b);
          expect(EFFORT_LEVELS.indexOf(budgetToLevel(lo))).toBeLessThanOrEqual(
            EFFORT_LEVELS.indexOf(budgetToLevel(hi)),
          );
        },
      ),
    );
  });

  it("maps large budgets to reasoning.effort max on openai-responses models that support max", () => {
    const body = { thinking: { type: "enabled", budget_tokens: 98304 } };
    const out = applyThinking(FORMATS.OPENAI_RESPONSES, "gpt-5.6-sol", body, "codex");
    expect(out?.reasoning?.effort).toBe("max");
  });
});

describe("applyThinking openai max-effort clamp", () => {
  it("clamps max effort from any client field to xhigh for OpenAI chat models", async () => {
    await fc.assert(
      fc.property(
        fc.oneof(
          fc.constant({ output_config: { effort: "max" } }),
          fc.constant({ reasoning_effort: "max" }),
          fc.integer({ min: 80385, max: 256000 }).map((budget_tokens) => ({
            thinking: { type: "enabled", budget_tokens },
          })),
        ),
        (body) => {
          const out = applyThinking(FORMATS.OPENAI, "gpt-5", structuredClone(body), "openai");
          expect(out.reasoning_effort).toBe("xhigh");
        },
      ),
    );
  });

  it("preserves supported OpenAI effort levels verbatim", async () => {
    await fc.assert(
      fc.property(fc.constantFrom("low", "medium", "high", "xhigh"), (effort) => {
        const out = applyThinking(FORMATS.OPENAI, "gpt-5", { reasoning_effort: effort }, "openai");
        expect(out.reasoning_effort).toBe(effort);
      }),
    );
  });
});
