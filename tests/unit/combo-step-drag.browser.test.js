import path from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
  import { PathnameContext, SearchParamsContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
  import { AppFrame } from "${ROOT}/src/ui/frame/AppFrame.tsx";
  import { CombosWorkbench } from "${ROOT}/src/app/(dashboard)/dashboard/combos/workbench/CombosWorkbench.tsx";

  Object.defineProperty(document, "cookie", { value: "" });
  window.EventSource = class extends EventTarget { close() {} };
  const paint = window.requestAnimationFrame.bind(window);
  window.painted = () => new Promise((done) => paint(() => paint(() => done())));
  window.serveCombo = (models) => {
    const combo = { id: "demo", name: "demo", models };
    const replies = {
      "/api/combos": { combos: [combo] },
      "/api/settings": {},
      "/api/combos/readiness": { steps: {} },
    };
    window.fetch = async (url, init) => {
      if (init?.method === "PUT") return Response.json(Object.assign(combo, JSON.parse(init.body)));
      return url in replies ? Response.json(replies[url]) : new Promise(() => {});
    };
  };
  let root;
  window.showCombo = () => {
    root?.unmount();
    root = createRoot(document.getElementById("root"));
    root.render(
      <AppRouterContext.Provider value={{ push() {}, replace() {} }}>
        <PathnameContext.Provider value="/dashboard/combos">
          <SearchParamsContext.Provider value={new URLSearchParams("combo=demo")}>
            <AppFrame><CombosWorkbench /></AppFrame>
          </SearchParamsContext.Provider>
        </PathnameContext.Provider>
      </AppRouterContext.Provider>,
    );
  };
`;

const SCREEN = { width: 375, height: 812 };
const FINGER_AT_BOTTOM_EDGE = SCREEN.height - 20;
const HOLD_STEP_MS = 100;
const FINGER_STRIDE = 16;
const steps = (count) => Array.from({ length: count }, (_, i) => `openai/demo-${i + 1}`);

let ui;
let harness;
let page;

beforeAll(async () => {
  const launching = launchUiBrowser();
  harness = bundleHarness(HARNESS);
  ui = await launching;
});

afterEach(async () => {
  await page?.context().close();
});

afterAll(async () => {
  await ui?.close();
});

const pane = () => page.locator("[data-detail-pane]");
const handles = () => page.getByRole("button", { name: "Drag to reorder" });
const order = () => page.locator("ol > li .font-mono").allTextContents();

async function showCombo() {
  await page.evaluate(() => window.showCombo());
  await handles().first().waitFor();
}

async function openCombo(models) {
  page = await ui.openPage('<div id="root"></div>', {
    extraCss: ICON_FOOTPRINT_CSS,
    contextOptions: { viewport: SCREEN, hasTouch: true, reducedMotion: "reduce" },
  });
  await page.addScriptTag({ content: harness });
  await page.evaluate((known) => window.serveCombo(known), models);
  await showCombo();
}

async function stopClock() {
  await page.clock.install({ time: 0 });
  await page.clock.pauseAt(60_000);
}

async function hold(ms) {
  for (let held = 0; held < ms; held += HOLD_STEP_MS) {
    await page.clock.runFor(HOLD_STEP_MS);
    await page.evaluate(() => window.painted());
  }
}

const scrolling = () =>
  pane().evaluate((el) => ({
    top: Math.round(el.scrollTop),
    end: el.scrollHeight - el.clientHeight,
    height: el.scrollHeight,
  }));

async function centreOf(handle) {
  const { x, y, width, height } = await handle.boundingBox();
  return { x: x + width / 2, y: y + height / 2 };
}

async function placeFirstStepAt(y) {
  const handle = await centreOf(handles().first());
  await pane().evaluate((el, by) => el.scrollBy(0, by), handle.y - y);
}

const secondStepOffset = () =>
  page.locator("ol").evaluate((list) => {
    const second = list.children[1].getBoundingClientRect();
    return second.top - list.getBoundingClientRect().top;
  });

async function liftWithFinger(handle) {
  const cdp = await page.context().newCDPSession(page);
  const { x, y: start } = await centreOf(handle);
  let y = start;
  const touch = async (type, touchPoints) => {
    await cdp.send("Input.dispatchTouchEvent", { type, touchPoints });
    await page.evaluate(() => window.painted());
  };
  await touch("touchStart", [{ x, y }]);
  return {
    async moveTo(target, arrived = async () => false) {
      while (y !== target && !(await arrived())) {
        y += Math.sign(target - y) * Math.min(FINGER_STRIDE, Math.abs(target - y));
        await touch("touchMove", [{ x, y }]);
      }
    },
    drop: () => touch("touchEnd", []),
  };
}

describe("Dragging a combo's step by touch", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([
    ["bottom", "first", ({ end }) => end],
    ["top", "last", () => 0],
  ])("at the %s edge scrolls the page to its limit and no further", async (edge, step, limit) => {
    await openCombo(steps(4));
    if (edge === "top") await pane().evaluate((el) => el.scrollTo(0, el.scrollHeight));
    const before = await scrolling();
    expect(before.end).toBeGreaterThan(0);
    const paneTop = (await pane().boundingBox()).y;
    await stopClock();

    const finger = await liftWithFinger(handles()[step]());
    await finger.moveTo(edge === "top" ? paneTop + 20 : FINGER_AT_BOTTOM_EDGE);
    await hold(4000);

    const held = { ...before, top: limit(before) };
    expect(await scrolling()).toEqual(held);
    await finger.drop();
    await expect.poll(scrolling).toEqual(held);
  });

  it("at the bottom edge reaches the end of a long list within seconds", async () => {
    await openCombo(steps(12));
    const before = await scrolling();
    await stopClock();

    const finger = await liftWithFinger(handles().first());
    await finger.moveTo(FINGER_AT_BOTTOM_EDGE);
    await hold(8000);

    expect(await scrolling()).toEqual({ ...before, top: before.end });
    await finger.drop();
  });

  it.each([
    ["low on the screen", 720, 4],
    ["in the middle", 480, 4],
    ["near the top", 130, 20],
  ])("step 1 let go below step 2 lands second, with the list %s", async (_place, y, count) => {
    const [first, second, ...rest] = steps(count);
    await openCombo([first, second, ...rest]);
    await placeFirstStepAt(y);
    const restingOffset = await secondStepOffset();
    const secondStepMadeRoom = async () => (await secondStepOffset()) < restingOffset - 1;
    await stopClock();

    const finger = await liftWithFinger(handles().first());
    await finger.moveTo(FINGER_AT_BOTTOM_EDGE, secondStepMadeRoom);
    expect(await secondStepMadeRoom()).toBe(true);
    await hold(1000);
    await finger.drop();
    await page.clock.resume();

    const reordered = [second, first, ...rest];
    await expect.poll(order).toEqual(reordered);
    await showCombo();
    expect(await order()).toEqual(reordered);
  });
});
