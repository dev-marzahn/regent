import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useRef, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Dialog, Field, ModelPicker, StandingPanel, Textarea } from "${ROOT}/src/ui/index.ts";

  const count = (length, item) => Array.from({ length }, (_, index) => item(index));
  const lines = (length) => count(length, (line) => <p key={line}>Line {line}</p>);
  const rows = count(80, (row) => "row " + row).join("\\n");
  const models = count(40, (id) => ({ id: "m" + id, name: "Model " + id }));

  function Panel() {
    const refs = [useRef(null), useRef(null)];
    return (
      <StandingPanel
        identity="panel"
        title="Details"
        toolbar={<div>Toolbar</div>}
        footer="Keys"
        surfaceRef={refs[0]}
        bodyRef={refs[1]}
        findReturnTarget={() => null}
        onClose={() => {}}
      >
        {lines(80)}
      </StandingPanel>
    );
  }

  function Demo() {
    const [shown, setShown] = useState(null);
    const [length, setLength] = useState(80);
    Object.assign(window, { setLength, setShown });
    return (
      <>
        <button onClick={() => setShown("dialog")}>Open dialog</button>
        <button onClick={() => setShown("panel")}>Open panel</button>
        <ModelPicker
          groups={[{ providerId: "demo", providerName: "Demo", models }]}
          value="m30"
          onChange={() => {}}
        />
        {shown === "panel" && <Panel />}
        <Dialog
          open={shown === "dialog"}
          onClose={() => setShown(null)}
          title="Import"
          footer={<button>Save</button>}
        >
          {lines(length)}
          <Field label="Rows"><Textarea rows={80} defaultValue={rows} /></Field>
          <button className="ui-control">Between</button>
          {lines(length)}
        </Dialog>
      </>
    );
  }
  createRoot(document.getElementById("root")).render(<Demo />);
`;
const VIEWPORTS = [
  { width: 1440, height: 900 },
  { width: 375, height: 812 },
];

let ui;
let harness;

beforeAll(async () => {
  const launching = launchUiBrowser();
  harness = bundleHarness(HARNESS);
  ui = await launching;
});

afterAll(async () => {
  await ui?.close();
});

async function openHarness(viewport, reducedMotion = "reduce") {
  const page = await ui.openPage('<div id="root"></div>', {
    contextOptions: { viewport, reducedMotion },
    extraCss: `${ICON_FOOTPRINT_CSS} :root { --motion-effects-fast-duration: 60s; }`,
  });
  await page.addScriptTag({ content: harness });
  return page;
}

async function open(viewport, button, reducedMotion) {
  const page = await openHarness(viewport, reducedMotion);
  await page.getByRole("button", { name: button }).click();
  await page.locator("[data-dialog-fades] > span").first().waitFor({ state: "attached" });
  return page;
}

const shownEdges = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll("[data-dialog-fades] > span")]
      .filter((fade) => getComputedStyle(fade).opacity === "1")
      .map((fade) => fade.dataset.edge),
  );
const edgesInFirstFrameAfterTimer = (page) =>
  page.evaluate(
    () =>
      new Promise((resolve) => {
        const reportFirstFrame = (_, firstFrame) => {
          firstFrame.disconnect();
          const shown = document.querySelectorAll("[data-dialog-fades] > [data-shown]");
          resolve([...shown].map((fade) => fade.dataset.edge));
        };
        new MutationObserver((_, insertion) => {
          const view = document.querySelector("[data-dialog-body]");
          if (!view) return;
          insertion.disconnect();
          new ResizeObserver(reportFirstFrame).observe(view);
        }).observe(document.body, { childList: true, subtree: true });
        setTimeout(() => window.setShown("dialog"));
      }),
  );
const greatestDistanceFromEdges = (page) =>
  page.evaluate(() => {
    const view = document.querySelector("[data-dialog-body]").getBoundingClientRect();
    const fades = [...document.querySelectorAll("[data-dialog-fades] > span")];
    const distances = fades.flatMap((fade) => {
      const { edge } = fade.dataset;
      const box = fade.getBoundingClientRect();
      return [box[edge] - view[edge], box.left - view.left, box.right - view.right];
    });
    return Math.max(...distances.map(Math.abs));
  });
const scrollBody = (page, top) =>
  page.locator("[data-dialog-body]").evaluate((view, to) => view.scrollTo(0, to), top);
const scrollTop = (page) => page.locator("[data-dialog-body]").evaluate((view) => view.scrollTop);
const roomBesideFades = (locator) =>
  locator.evaluate((element) => {
    const view = document.querySelector("[data-dialog-body]").getBoundingClientRect();
    const fade = document.querySelector("[data-dialog-fades] > span").offsetHeight;
    const { top, bottom } = element.getBoundingClientRect();
    return Math.min(top - view.top, view.bottom - bottom) - fade;
  });
const roomBesideFadesAtCursor = (page) =>
  page.locator("textarea").evaluate((field) => {
    const view = document.querySelector("[data-dialog-body]").getBoundingClientRect();
    const fade = document.querySelector("[data-dialog-fades] > span").offsetHeight;
    const { lineHeight, paddingTop } = getComputedStyle(field);
    const height = parseFloat(lineHeight);
    const row = field.value.slice(0, field.selectionEnd).split("\n").length - 1;
    const textTop = field.getBoundingClientRect().top + parseFloat(paddingTop) - field.scrollTop;
    const top = textTop + row * height;
    return Math.min(top - view.top, view.bottom - top - height) - fade;
  });

describe("A dialog's fades in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each(VIEWPORTS)("mark each edge that hides content at $width", async (viewport) => {
    const page = await open(viewport, "Open dialog");
    await scrollBody(page, 0);
    await expect.poll(() => shownEdges(page)).toEqual(["bottom"]);
    await scrollBody(page, 200);
    await expect.poll(() => shownEdges(page)).toEqual(["top", "bottom"]);
    await scrollBody(page, 100_000);
    await expect.poll(() => shownEdges(page)).toEqual(["top"]);
    expect(await greatestDistanceFromEdges(page)).toBeLessThan(1);
  });

  it("are in the first frame of a dialog that a timer opens", async () => {
    const page = await openHarness(VIEWPORTS[0]);
    expect(await edgesInFirstFrameAfterTimer(page)).toContain("bottom");
  });

  it("are there at once on opening, and fade in on a scroll", async () => {
    const page = await open(VIEWPORTS[0], "Open panel", "no-preference");
    expect(await shownEdges(page)).toEqual(["bottom"]);
    await scrollBody(page, 200);
    const topFade = page.locator("[data-dialog-fades] > [data-edge=top]");
    await expect.poll(() => topFade.evaluate((fade) => fade.getAnimations().length)).toBe(1);
    expect(await shownEdges(page)).toEqual(["bottom"]);
  });

  it("start below the panel's toolbar, with none at the end of a sheet", async () => {
    const page = await open(VIEWPORTS[1], "Open panel");
    await scrollBody(page, 200);
    await expect.poll(() => shownEdges(page)).toEqual(["top"]);
    const [toolbar, view] = await page.evaluate(() => [
      document.querySelector("[role=dialog] .border-b").getBoundingClientRect().bottom,
      document.querySelector("[data-dialog-body]").getBoundingClientRect().top,
    ]);
    expect(view).toBeCloseTo(toolbar, 0);
  });

  it.each(VIEWPORTS)(
    "start below the picker's search field and leave its highlighted row clear at $width",
    async (viewport) => {
      const page = await open(viewport, "Model 30");
      await expect.poll(() => shownEdges(page)).toEqual(["top", "bottom"]);
      const search = await page.getByRole("dialog").locator(".ui-search").boundingBox();
      const view = await page.locator("[data-dialog-body]").boundingBox();
      expect(view.y).toBeCloseTo(search.y + search.height, 0);
      const current = page.getByRole("option", { selected: true });
      expect(await roomBesideFades(current)).toBeGreaterThanOrEqual(0);
      await page.getByRole("combobox").press("ArrowDown");
      const next = page.locator("[role=option][data-focus]");
      expect(await roomBesideFades(next)).toBeGreaterThanOrEqual(0);
    },
  );

  it.each(VIEWPORTS)("never cover the focused control or cursor at $width", async (viewport) => {
    const page = await open(viewport, "Open dialog");
    await scrollBody(page, 0);
    const between = page.getByRole("button", { name: "Between" });
    await between.focus();
    await expect.poll(() => roomBesideFades(between)).toBeGreaterThanOrEqual(0);
    const field = page.locator("textarea");
    await field.focus();
    for (const row of [0, 40, 79, 20]) {
      await field.evaluate((element, to) => {
        const at = element.value.indexOf(`row ${to}`);
        element.setSelectionRange(at, at);
      }, row);
      await expect.poll(() => roomBesideFadesAtCursor(page)).toBeGreaterThanOrEqual(0);
    }
  });

  it("let a press through and wait for its release before they scroll it clear", async () => {
    const page = await open(VIEWPORTS[0], "Open dialog");
    const between = page.getByRole("button", { name: "Between" });
    await between.evaluate((button) => {
      const view = document.querySelector("[data-dialog-body]");
      view.scrollTop += button.getBoundingClientRect().bottom - view.getBoundingClientRect().bottom;
    });
    const before = await scrollTop(page);
    const { x, y, width, height } = await between.boundingBox();
    await page.mouse.move(x + width / 2, y + height / 2);
    await page.mouse.down();
    expect(await between.evaluate((button) => button === document.activeElement)).toBe(true);
    expect(await scrollTop(page)).toBe(before);
    await page.mouse.up();
    expect(await roomBesideFades(between)).toBeGreaterThanOrEqual(0);
  });

  it("follow a change in the content's or the window's height", async () => {
    const page = await open({ width: 1440, height: 3000 }, "Open dialog");
    await page.evaluate(() => window.setLength(0));
    await expect.poll(() => shownEdges(page)).toEqual([]);
    await page.setViewportSize({ width: 1440, height: 600 });
    await expect.poll(() => shownEdges(page)).not.toEqual([]);
  });
});
