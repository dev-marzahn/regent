/**
 * Quota Tracker deep links (#4217): /dashboard/quota?provider=codex opens that
 * provider, ?account=<id> opens one account, and selecting either updates the
 * URL. The workbench is a client component, so the source text is checked.
 */
import { describe, it, expect } from "vite-plus/test";
import { sourceOf } from "./helpers/sourceFiles.js";

const src = sourceOf(
  import.meta.glob("../../src/app/*/dashboard/quota/workbench/QuotaWorkbench.tsx", {
    query: "?raw",
  }),
);

describe("Quota workbench — URL selection sync (#4217)", () => {
  it("reads the selection from ?provider= and ?account=", () => {
    expect(src).toContain("useSearchParams");
    expect(src).toContain("quotaViewFromParams(searchParams)");
  });

  it("writes the selection back with router.replace", () => {
    expect(src).toContain("useRouter");
    expect(src).toContain("router.replace");
    expect(src).toContain('p.delete("provider")');
    expect(src).toMatch(/p\.set\(next\.kind === "provider"/);
  });

  it("keeps the timeline range in ?range= and never restores a stored view", () => {
    expect(src).toContain("quotaViewFromParams(searchParams)");
    expect(src).toContain('p.set("range"');
    expect(src).not.toMatch(/localStorage\.getItem/);
    expect(src).toContain("localStorage.removeItem(LEGACY_LAST_VIEW_KEY)");
  });
});
