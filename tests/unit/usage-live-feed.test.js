import * as fc from "fast-check";
import { describe, expect, it } from "vite-plus/test";
import { isFailed, fmtCost } from "@/app/(dashboard)/dashboard/usage/live/useUsage";

const SUCCESS_STATUSES = new Set(["", "ok", "success", "completed", "200"]);

describe("usage live feed helpers", () => {
  it("treats only non-success statuses as failed", () => {
    for (const s of SUCCESS_STATUSES) expect(isFailed(s)).toBe(false);
    fc.assert(
      fc.property(
        fc.string().filter((s) => !SUCCESS_STATUSES.has(s.toLowerCase())),
        (status) => {
          expect(isFailed(status)).toBe(true);
        },
      ),
    );
  });

  it("formats tiny positive costs as <$0.01, mid-range with two decimals, and >= $100 as whole dollars", () => {
    expect(fmtCost(0)).toBe("$0.00");
    expect(fmtCost(12.345)).toBe("$12.35");
    fc.assert(
      fc.property(fc.double({ min: 1e-9, max: 0.009999, noNaN: true }), (tiny) => {
        expect(fmtCost(tiny)).toBe("<$0.01");
      }),
    );
    fc.assert(
      fc.property(fc.double({ min: 0.01, max: 99.999, noNaN: true }), (amount) => {
        expect(fmtCost(amount)).toMatch(/^\$\d+\.\d{2}$/);
      }),
    );
    fc.assert(
      fc.property(fc.double({ min: 100, max: 1e6, noNaN: true }), (large) => {
        expect(fmtCost(large)).toMatch(/^\$\d+$/);
      }),
    );
  });
});
