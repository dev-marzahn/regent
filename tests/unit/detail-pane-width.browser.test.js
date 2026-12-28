import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { StepCard } from "@/app/(dashboard)/dashboard/request-pipelines/workbench/StepCard";
import { WorkbenchDetail } from "@/ui/Workbench";
import { ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

vi.mock("@/shared/components", () => ({ ModelSelectModal: () => null }));
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { ComboDetail } = await import("@/app/(dashboard)/dashboard/combos/workbench/ComboDetail");
const { MediaComboDetail } =
  await import("@/app/(dashboard)/dashboard/media-providers/workbench/MediaComboDetail");
const { ProviderOverview } =
  await import("@/app/(dashboard)/dashboard/providers/workbench/ProviderOverview");

const SHORTEST_NAME = 96;
const LONG_NAME = "A compatible provider with a long name";
const ignore = () => {};

const provider = (status, stats) => ({
  id: "openai",
  name: LONG_NAME,
  kind: "apikey",
  iconSrc: null,
  noAuth: false,
  authTypes: ["apikey"],
  connections: [],
  stats: { total: 2, connected: 1, error: 1, allDisabled: false, ...stats },
  status,
});

const PLACES = {
  "a smart combo": h(ComboDetail, {
    combo: { id: "c1", name: "demo", models: ["openai/gpt-demo-with-a-long-name", "groq/demo"] },
    api: {
      strategyOf: () => "smart",
      settingsFor: () => ({ routerModel: "ollama/clef" }),
      readiness: {},
    },
    onBack: ignore,
    onRename: ignore,
  }),
  "a media combo": h(MediaComboDetail, {
    combo: { id: "m1", name: "search", kind: "webSearch", models: ["tavily", "exa"] },
    kind: {
      id: "webSearch",
      label: "Web Search",
      endpoint: { method: "POST", path: "/v1/search" },
    },
    connections: [],
    onChanged: ignore,
    onDeleted: ignore,
  }),
  "the overview of Providers": h(ProviderOverview, {
    totals: { available: 9, live: 1, accounts: 4, healthy: 2, failing: 1, free: 0 },
    attention: [provider("degraded", { errorCode: "429", errorTime: "12 hours ago" })],
    live: [provider("ok", {})],
    testing: null,
    onTest: ignore,
    onSelect: ignore,
    onConnect: ignore,
    hrefFor: () => "/",
  }),
  "a pipeline step": h(StepCard, {
    index: 0,
    step: { kind: "tag", tag: "system-reminder", depth: 2, replacement: "" },
    stat: { matches: 128, replaced: 126, preserved: 2 },
    count: 2,
    onChange: ignore,
    onMove: ignore,
    onRemove: ignore,
  }),
};

function findPaneFaults(shortestName) {
  const pane = document.querySelector("[data-detail-pane]");
  const shown = (selector) =>
    [...pane.querySelectorAll(selector)].filter((el) => el.checkVisibility());
  const faults = [];
  if (pane.scrollWidth > pane.clientWidth) faults.push("the pane scrolls sideways");
  for (const control of shown("button, [role=radiogroup]")) {
    const card = control.parentElement.closest(".border") ?? pane;
    const { left, right } = card.getBoundingClientRect();
    const box = control.getBoundingClientRect();
    if (box.left < left || box.right > right)
      faults.push(`${control.ariaLabel ?? control.textContent} leaves its card`);
  }
  for (const name of shown(".truncate")) {
    const isCut = name.scrollWidth > name.clientWidth;
    if (isCut && name.clientWidth < shortestName)
      faults.push(`${name.textContent} is cut to ${name.clientWidth}`);
  }
  return faults;
}

let ui;
let page;

beforeAll(async () => {
  ui = await launchUiBrowser();
});

afterEach(async () => {
  await page?.context().close();
});

afterAll(async () => {
  await ui?.close();
});

async function openPane(content, { window, pane }) {
  const detail = h(
    WorkbenchDetail,
    { detailOpen: true, backLabel: "All", onBack: ignore },
    content,
  );
  page = await ui.openPage(
    renderToStaticMarkup(h("div", { style: { display: "flex", width: pane } }, detail)),
    {
      extraCss: ICON_FOOTPRINT_CSS,
      contextOptions: { viewport: { width: window, height: 900 }, reducedMotion: "reduce" },
    },
  );
}

const rowOf = async (name) => (await page.getByRole("button", { name }).boundingBox()).y;

describe("what stands in a detail pane", { tags: ["kind/ui", "feature/ui"] }, () => {
  describe.each([
    { window: 375, pane: 375 },
    { window: 768, pane: 382 },
    { window: 800, pane: 414 },
    { window: 1440, pane: 1054 },
  ])("$pane wide in a window of $window", (widths) => {
    it.each(Object.entries(PLACES))(
      "keeps %s in its card, with readable names",
      async (_, place) => {
        await openPane(place, widths);
        expect(await page.evaluate(findPaneFaults, SHORTEST_NAME)).toEqual([]);
      },
    );
  });

  it("moves a step's arrows below its other buttons when the pane is under 600 wide", async () => {
    const arrowsAreBelow = async () => (await rowOf("Move down")) > (await rowOf("Remove step"));
    await openPane(PLACES["a pipeline step"], { window: 1000, pane: 600 });
    expect(await arrowsAreBelow()).toBe(false);
    await page.locator("[data-detail-pane]").evaluate((el) => (el.style.maxWidth = "599px"));
    expect(await arrowsAreBelow()).toBe(true);
  });
});
