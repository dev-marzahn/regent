import fs from "node:fs";
import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { launchUiBrowser } from "./helpers/uiBrowser.js";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { ProviderOverview } =
  await import("@/app/(dashboard)/dashboard/providers/workbench/ProviderOverview");

const ROOT = path.resolve(import.meta.dirname, "../..");
const INTER_MEDIUM_B64 = fs
  .readFileSync(path.join(ROOT, "public/fonts/inter/Inter-Medium.woff2"))
  .toString("base64");
const TEST_CSS = [
  ".material-symbols-outlined{display:inline-block;width:1em;height:1em;overflow:hidden}",
  `@font-face{font-family:"Inter";font-style:normal;font-weight:500;src:url(data:font/woff2;base64,${INTER_MEDIUM_B64}) format("woff2")}`,
].join("\n");

const FAILING_PROVIDER = {
  id: "groq",
  name: "Groq",
  kind: "apikey",
  iconSrc: null,
  noAuth: false,
  authTypes: ["apikey"],
  connections: [],
  stats: {
    total: 2,
    connected: 1,
    error: 1,
    allDisabled: false,
    errorCode: "429",
    errorTime: "2m ago",
    lastError: "Rate limited",
  },
  status: "degraded",
};

const TOTALS = {
  available: 94,
  live: 14,
  accounts: 16,
  healthy: 15,
  failing: 1,
  free: 1,
};

function renderOverviewMarkup() {
  return renderToStaticMarkup(
    h(
      "main",
      { id: "overview-root", className: "min-w-0 flex-1 overflow-y-auto" },
      h(ProviderOverview, {
        totals: TOTALS,
        attention: [FAILING_PROVIDER],
        live: [],
        testing: null,
        onTest: () => {},
        onSelect: () => {},
      }),
    ),
  );
}

describe("ProviderOverview", () => {
  it("renders a failing provider card with attention actions", () => {
    const markup = renderOverviewMarkup();
    expect(markup).toContain("Needs attention");
    expect(markup).toContain("Groq");
    expect(markup).toContain("1 of 2 accounts failing");
    expect(markup).toContain("Re-test");
    expect(markup).toContain("Inspect accounts");
  });
});

describe("ProviderOverview layout in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  let ui;

  beforeAll(async () => {
    ui = await launchUiBrowser();
  });

  afterAll(async () => {
    await ui?.close();
  });

  it("fits a 375px viewport without horizontal overflow when a provider needs attention", async () => {
    const page = await ui.openPage(renderOverviewMarkup(), {
      extraCss: TEST_CSS,
      contextOptions: {
        viewport: { width: 375, height: 812 },
      },
    });

    const metrics = await page.evaluate(async () => {
      await document.fonts.ready;
      const root = document.getElementById("overview-root");
      const overview = root.firstElementChild;
      const attentionSection = root.querySelector("section");
      return {
        viewportWidth: document.documentElement.clientWidth,
        docScrollWidth: document.documentElement.scrollWidth,
        rootScrollWidth: root.scrollWidth,
        overviewScrollWidth: overview.scrollWidth,
        sectionClientWidth: attentionSection.clientWidth,
        sectionScrollWidth: attentionSection.scrollWidth,
      };
    });

    await page.context().close();

    expect(metrics.overviewScrollWidth).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(metrics.rootScrollWidth).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(metrics.docScrollWidth).toBeLessThanOrEqual(metrics.viewportWidth);
    expect(metrics.sectionScrollWidth).toBeLessThanOrEqual(metrics.sectionClientWidth);
  });
});
