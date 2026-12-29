import path from "node:path";
import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import { StepCard } from "@/app/(dashboard)/dashboard/request-pipelines/workbench/StepCard";
import { WorkbenchDetail } from "@/ui/Workbench";
import { bundleHarness, ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

vi.mock("@/shared/components", () => ({ ModelSelectModal: () => null }));
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { ComboDetail } = await import("@/app/(dashboard)/dashboard/combos/workbench/ComboDetail");
const { MediaComboDetail } =
  await import("@/app/(dashboard)/dashboard/media-providers/workbench/MediaComboDetail");
const { ProviderOverview } =
  await import("@/app/(dashboard)/dashboard/providers/workbench/ProviderOverview");
const { Overview: PipelinesOverview } =
  await import("@/app/(dashboard)/dashboard/request-pipelines/workbench/Overview");
const { PastePanel } = await import("@/app/(dashboard)/dashboard/cli-tools/connect/PastePanel");
const { PiModelCaps } = await import("@/app/(dashboard)/dashboard/cli-tools/connect/piCaps");
const { TtsExample } =
  await import("@/app/(dashboard)/dashboard/media-providers/workbench/examples/TtsExample");
const { GenericExample } =
  await import("@/app/(dashboard)/dashboard/media-providers/workbench/examples/GenericExample");

const SHORTEST_NAME = 96;
const WIDE_PANE = 600;
const LONG_NAME = "A compatible provider with a long name";
const LONG_PIPELINE = "a-pipeline-with-a-long-name";
const LONG_MODEL = "a-combo-with-a-name-far-too-long-for-the-button-it-is-shown-in";
const TOOL_PAGE = "mx-auto max-w-4xl space-y-6 px-4 py-6 md:px-8 md:py-8";
const MEDIA_PAGE = "mx-auto max-w-3xl px-4 py-6 sm:px-6 sm:py-8 lg:px-8";
const ignore = () => {};
const onPage = (className, part) => h("div", { className }, part);

const SRC = path.resolve(import.meta.dirname, "../../src");
const PASTE_HARNESS = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { PastePanel } from "${SRC}/app/(dashboard)/dashboard/cli-tools/connect/PastePanel.tsx";
  import { WorkbenchDetail } from "${SRC}/ui/Workbench.tsx";

  window.fetch = async (url) =>
    url === "/api/combos"
      ? Response.json({ combos: [{ id: "c1", name: "${LONG_MODEL}" }] })
      : new Response("{}", { status: 404 });
  createRoot(document.getElementById("root")).render(
    <WorkbenchDetail detailOpen backLabel="All" onBack={() => {}}>
      <div className="${TOOL_PAGE}"><PastePanel toolId="cursor" /></div>
    </WorkbenchDetail>,
  );
`;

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
  "a pipeline step between markers": h(StepCard, {
    index: 0,
    step: {
      kind: "markers",
      start: "<!-- GFX_START -->",
      end: "<!-- GFX_END -->",
      depth: 1,
      replacement: "",
    },
    stat: null,
    count: 2,
    onChange: ignore,
    onMove: ignore,
    onRemove: ignore,
  }),
  "the overview of Request Pipelines": h(PipelinesOverview, {
    api: {
      pipelines: [
        {
          name: LONG_PIPELINE,
          rules: [{ kind: "redact" }],
          attach: { keys: ["k1"], combos: ["a-combo-with-a-long-name"] },
        },
      ],
      keys: [{ id: "k1", name: "A customer's key with a long name" }],
      usage: {},
    },
    onOpen: ignore,
    onCreate: ignore,
  }),
  "a tool to paste from": onPage(TOOL_PAGE, h(PastePanel, { toolId: "cursor" })),
  "Pi's model limits": onPage(
    TOOL_PAGE,
    h(PiModelCaps, {
      values: { baseUrl: "", apiKey: "", models: ["openrouter/openai/gpt-demo-with-a-long-name"] },
      extra: {},
      setExtra: ignore,
      disabled: false,
    }),
  ),
  "a speech example": onPage(MEDIA_PAGE, h(TtsExample, { providerId: "openai" })),
  "an image example": onPage(
    MEDIA_PAGE,
    h(GenericExample, { providerId: "openai", kind: "image", connections: [] }),
  ),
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
  for (const tabs of shown("[role=radiogroup]")) {
    if (tabs.offsetWidth > tabs.parentElement.clientWidth)
      faults.push(`the tabs of ${tabs.ariaLabel} run past their track`);
  }
  return faults;
}

const cutMarkers = () =>
  [...document.querySelectorAll('input[placeholder^="<!--"]')]
    .filter((field) => field.scrollWidth > field.clientWidth)
    .map((field) => field.value);

let ui;
let pasteHarness;
let page;

beforeAll(async () => {
  const launching = launchUiBrowser();
  pasteHarness = bundleHarness(PASTE_HARNESS);
  ui = await launching;
});

afterEach(async () => {
  await page?.context().close();
});

afterAll(async () => {
  await ui?.close();
});

async function openBeside({ window, pane }, detail) {
  page = await ui.openPage(
    renderToStaticMarkup(h("div", { id: "root", style: { display: "flex", width: pane } }, detail)),
    {
      extraCss: ICON_FOOTPRINT_CSS,
      contextOptions: { viewport: { width: window, height: 900 }, reducedMotion: "reduce" },
    },
  );
}

const openPane = (content, widths) =>
  openBeside(
    widths,
    h(WorkbenchDetail, { detailOpen: true, backLabel: "All", onBack: ignore }, content),
  );

async function openPasteWithLongModel(widths) {
  await openBeside(widths);
  await page.addScriptTag({ content: pasteHarness });
  const chosen = page.getByRole("button", { name: "Model", exact: true });
  await chosen.click();
  await page.getByRole("dialog").getByRole("button", { name: LONG_MODEL }).click();
  await chosen.getByText(LONG_MODEL).waitFor();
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

    it("shows both markers of a pipeline step whole", async () => {
      await openPane(PLACES["a pipeline step between markers"], widths);
      expect(await page.locator('input[placeholder^="<!--"]').count()).toBe(2);
      expect(await page.evaluate(cutMarkers)).toEqual([]);
    });

    it("keeps a long model chosen for a tool to paste from in its card", async () => {
      await openPasteWithLongModel(widths);
      expect(await page.evaluate(findPaneFaults, SHORTEST_NAME)).toEqual([]);
    });

    it("shows an arrow to each pipeline only in a wide pane", async () => {
      await openPane(PLACES["the overview of Request Pipelines"], widths);
      const arrows = page.getByText("arrow_forward", { exact: true }).filter({ visible: true });
      const pipelines = page.getByRole("button", { name: LONG_PIPELINE });
      expect(await arrows.count()).toBe(widths.pane < WIDE_PANE ? 0 : await pipelines.count());
    });
  });

  it("moves a step's arrows below its other buttons when the pane is under 600 wide", async () => {
    const arrowsAreBelow = async () => (await rowOf("Move down")) > (await rowOf("Remove step"));
    await openPane(PLACES["a pipeline step"], { window: 1000, pane: 600 });
    expect(await arrowsAreBelow()).toBe(false);
    await page.locator("[data-detail-pane]").evaluate((el) => (el.style.maxWidth = "599px"));
    expect(await arrowsAreBelow()).toBe(true);
  });
});
