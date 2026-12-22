import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { matchPattern } from "open-sse/providers/pricing.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("matchPattern", () => {
  it("compiles a pattern once, however many models it is matched against", () => {
    const compile = vi.spyOn(globalThis, "RegExp");

    const matches = ["Acme-2.5-pro", "acme-2x5-pro", "acme-2.5-mini", "ACME-2.5-ultra-pro"].filter(
      (model) => matchPattern("acme-2.5*pro", model),
    );

    expect(matches).toEqual(["Acme-2.5-pro", "ACME-2.5-ultra-pro"]);
    expect(compile).toHaveBeenCalledTimes(1);
  });
});
