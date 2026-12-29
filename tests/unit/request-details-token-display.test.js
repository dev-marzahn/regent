import * as fc from "fast-check";
import { describe, it, expect } from "vite-plus/test";
import {
  getCachedTokens,
  getCacheCreationTokens,
  getInputTokens,
  getOutputTokens,
  fmtCompactTokens,
} from "@/app/(dashboard)/dashboard/usage/components/tokenDisplay.js";

describe("token display helpers", () => {
  it("reads OpenAI and Claude input, output, cached, and cache-creation token fields safely", () => {
    expect(getOutputTokens({ input_tokens: 50, output_tokens: 100 })).toBe(100);
    expect(getOutputTokens({ prompt_tokens: 50, completion_tokens: 100 })).toBe(100);
    expect(getInputTokens({ prompt_tokens: 100 })).toBe(100);
    expect(getInputTokens({ input_tokens: 50 })).toBe(50);
    expect(getInputTokens({ prompt_tokens: 10, cached_tokens: 200 })).toBe(200);
    expect(getCachedTokens({ cache_read_input_tokens: 42 })).toBe(42);
    expect(getCacheCreationTokens({ cache_creation_input_tokens: 17 })).toBe(17);

    for (const empty of [undefined, null, {}]) {
      expect(getInputTokens(empty)).toBe(0);
      expect(getOutputTokens(empty)).toBe(0);
      expect(getCachedTokens(empty)).toBe(0);
      expect(getCacheCreationTokens(empty)).toBe(0);
    }
    expect(() => getOutputTokens(undefined).toLocaleString()).not.toThrow();
  });
});

describe("fmtCompactTokens", () => {
  it("formats zero, nullish, exact tier examples, and boundary promotions into the next unit", () => {
    expect(fmtCompactTokens(0)).toBe("0");
    expect(fmtCompactTokens(null)).toBe("0");
    expect(fmtCompactTokens(undefined)).toBe("0");
    expect(fmtCompactTokens(842)).toBe("842");
    expect(fmtCompactTokens(1000)).toBe("1.0K");
    expect(fmtCompactTokens(15_400)).toBe("15.4K");
    expect(fmtCompactTokens(550_000_000)).toBe("550.0M");
    expect(fmtCompactTokens(1_000_000_000)).toBe("1.0B");
    expect(fmtCompactTokens(1_100_000_000)).toBe("1.1B");
    expect(fmtCompactTokens(1_650_000_000)).toBe("1.6B");
    expect(fmtCompactTokens(2_200_000_000)).toBe("2.2B");
    expect(fmtCompactTokens(1_250_000_000_000)).toBe("1.3T");
    expect(fmtCompactTokens(999_950)).toBe("1.0M");
    expect(fmtCompactTokens(999_950_000)).toBe("1.0B");
    expect(fmtCompactTokens(999_950_000_000)).toBe("1.0T");
  });

  it("formats integers across magnitude tiers with one decimal place, exact suffix, and rounded mantissa", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 999 }), (n) => {
        expect(fmtCompactTokens(n)).toBe(String(n));
      }),
    );
    const tiers = [
      { min: 1e3, max: 999_949, divisor: 1e3, suffix: "K" },
      { min: 1e6, max: 999_949_999, divisor: 1e6, suffix: "M" },
      { min: 1e9, max: 999_949_999_999, divisor: 1e9, suffix: "B" },
      { min: 1e12, max: 999_949_999_999_999, divisor: 1e12, suffix: "T" },
    ];
    for (const { min, max, divisor, suffix } of tiers) {
      await fc.assert(
        fc.property(fc.integer({ min, max }), (n) => {
          const out = fmtCompactTokens(n);
          expect(out.endsWith(suffix)).toBe(true);
          const rawMantissa = out.slice(0, -1);
          expect(rawMantissa).toMatch(/^\d+\.\d$/);
          const mantissa = Number(rawMantissa);
          expect(mantissa).toBeGreaterThanOrEqual(1);
          expect(mantissa).toBeLessThan(1000);
          expect(Math.abs(mantissa - n / divisor)).toBeLessThanOrEqual(0.0500001);
        }),
        { numRuns: 25 },
      );
    }
  });
});
