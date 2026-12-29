import * as fc from "fast-check";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vite-plus/test";
import { AreaChart } from "@/app/(dashboard)/dashboard/usage/live/shared";
import { isFailed, fmtCost } from "@/app/(dashboard)/dashboard/usage/live/useUsage";

const SUCCESS_STATUSES = new Set(["", "ok", "success", "completed", "200"]);

describe("usage live feed helpers", () => {
  it("treats only non-success statuses as failed", async () => {
    for (const s of SUCCESS_STATUSES) expect(isFailed(s)).toBe(false);
    await fc.assert(
      fc.property(
        fc.string().filter((s) => !SUCCESS_STATUSES.has(s.toLowerCase())),
        (status) => {
          expect(isFailed(status)).toBe(true);
        },
      ),
    );
  });

  it("formats tiny positive costs as <$0.01, mid-range with two decimals, and >= $100 as whole dollars", async () => {
    expect(fmtCost(0)).toBe("$0.00");
    expect(fmtCost(12.345)).toBe("$12.35");
    await fc.assert(
      fc.property(fc.double({ min: 1e-9, max: 0.009999, noNaN: true }), (tiny) => {
        expect(fmtCost(tiny)).toBe("<$0.01");
      }),
    );
    await fc.assert(
      fc.property(fc.double({ min: 0.01, max: 99.999, noNaN: true }), (amount) => {
        expect(fmtCost(amount)).toMatch(/^\$\d+\.\d{2}$/);
      }),
    );
    await fc.assert(
      fc.property(fc.double({ min: 100, max: 1e6, noNaN: true }), (large) => {
        expect(fmtCost(large)).toMatch(/^\$\d+$/);
      }),
    );
  });

  it("puts at most five trend labels under their own points, the first and the last among them, a quarter of the width apart", async () => {
    await fc.assert(
      fc.property(fc.integer({ min: 1, max: 400 }), (count) => {
        const points = Array.from({ length: count }, (_, i) => ({ label: `day-${i}`, requests: i }));
        const chart = renderToStaticMarkup(
          createElement(AreaChart, { points, metric: "requests" }),
        );
        const line = chart.match(/ d="(M[^"Z]*)"/)[1];
        const drawnAt = [...line.matchAll(/[ML]([\d.]+) /g)].map(([, x]) => (Number(x) / 600) * 100);
        const labels = [
          ...chart.matchAll(/margin-inline-start:([\d.]+)%[^>]*>day-(\d+)</g),
        ].map(([, position, day]) => ({ position: Number(position), day: Number(day) }));

        expect(chart.match(/day-\d+/g)).toHaveLength(labels.length);
        expect(labels.length).toBeLessThanOrEqual(5);
        expect(labels.at(0).day).toBe(0);
        expect(labels.at(-1).day).toBe(count - 1);
        for (const { position, day } of labels) expect(position).toBeCloseTo(drawnAt[day], 1);
        for (const [i, { position }] of labels.slice(1).entries())
          expect(position - labels[i].position).toBeGreaterThanOrEqual(25 - 1e-9);
      }),
      { numRuns: 30, examples: [[1], [6], [7], [8], [24], [30], [60]] },
    );
  });
});
