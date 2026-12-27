import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, finishMotions, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const BAR_WIDTH = 300;

let ui;
let harness;

beforeAll(async () => {
  harness = bundleHarness(`
    import React from "react";
    import { flushSync } from "react-dom";
    import { createRoot } from "react-dom/client";
    import { ProgressBar } from "${ROOT}/src/ui/ProgressBar.tsx";

    const root = createRoot(document.getElementById("root"));
    window.show = (ratio) =>
      flushSync(() =>
        root.render(
          <ProgressBar label="Monthly budget" ratio={ratio} tone="success" word="On track" />,
        ),
      );
  `);
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

async function openBar({ width = 1440, dir = "ltr", reducedMotion = "no-preference" } = {}) {
  const page = await ui.openPage(
    `<div id="root" dir="${dir}" style="width: ${BAR_WIDTH}px"></div>`,
    { contextOptions: { viewport: { width, height: 800 }, reducedMotion } },
  );
  await page.addScriptTag({ content: harness });
  return page;
}

const showRatio = (page, ratio) => page.evaluate((next) => window.show(next), ratio);

const partsFromStart = (page) =>
  page.evaluate(() => {
    const bar = document.querySelector("[role=progressbar]");
    const outer = bar.getBoundingClientRect();
    const isRtl = getComputedStyle(bar).direction === "rtl";
    const [fill, track] = [...bar.children].map((part) => {
      const { left, right, width } = part.getBoundingClientRect();
      return { start: isRtl ? outer.right - right : left - outer.left, length: width };
    });
    const stopDotOpacity = Number(getComputedStyle(bar.children[1], "::after").opacity);
    return { barHeight: outer.height, fill, track, stopDotOpacity };
  });

describe("the progress bar in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([
    [375, "ltr"],
    [1440, "ltr"],
    [1440, "rtl"],
  ])("keeps every extent apart at %i in %s", async (width, dir) => {
    const page = await openBar({ width, dir, reducedMotion: "reduce" });
    const partsAt = async (ratio) => {
      await showRatio(page, ratio);
      return partsFromStart(page);
    };
    const justStarted = await partsAt(0.001);
    const partWay = await partsAt(0.6);
    const almostFull = await partsAt(0.999);

    for (const { fill, track, stopDotOpacity } of [justStarted, partWay, almostFull]) {
      expect(fill.start).toBeCloseTo(0, 1);
      expect(track.start).toBeGreaterThan(fill.length + 1);
      expect(track.start + track.length).toBeCloseTo(BAR_WIDTH, 1);
      expect(stopDotOpacity).toBe(1);
    }
    expect(justStarted.fill.length).toBeCloseTo(justStarted.barHeight, 1);
    expect(partWay.fill.length).toBeCloseTo(BAR_WIDTH * 0.6, 1);
    expect(almostFull.track.length).toBeCloseTo(almostFull.barHeight, 1);

    await showRatio(page, 0);
    const empty = await partsFromStart(page);
    expect(empty.fill.length).toBe(0);
    expect(empty.track).toEqual({ start: 0, length: BAR_WIDTH });
    expect(empty.stopDotOpacity).toBe(1);

    for (const ratio of [1, 1.24]) {
      await showRatio(page, ratio);
      const full = await partsFromStart(page);
      expect(full.fill).toEqual({ start: 0, length: BAR_WIDTH });
      expect(full.track.length).toBe(0);
      expect(full.stopDotOpacity).toBe(0);
    }
    await page.context().close();
  });

  it.each([
    ["no-preference", ["--progress-filled"]],
    ["reduce", []],
  ])("moves only to a changed value (%s)", async (reducedMotion, expected) => {
    const page = await openBar({ reducedMotion });
    const motions = () =>
      page.evaluate(() =>
        document
          .querySelector("[role=progressbar]")
          .getAnimations()
          .map((motion) => motion.transitionProperty),
      );
    await showRatio(page, 0.2);
    expect(await motions()).toEqual([]);

    await page.evaluate(() => {
      window.show(0.8);
      document.getAnimations().forEach((motion) => motion.pause());
    });
    expect(await motions()).toEqual(expected);
    await finishMotions(page);
    expect((await partsFromStart(page)).fill.length).toBeCloseTo(BAR_WIDTH * 0.8, 1);
    await page.context().close();
  });
});
