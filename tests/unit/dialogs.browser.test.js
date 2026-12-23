import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, finishMotions, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useRef, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Dialog } from "${ROOT}/src/ui/Dialog.tsx";
  import { StandingPanel } from "${ROOT}/src/ui/StandingPanel.tsx";

  function Panel({ onClose }) {
    const surfaceRef = useRef(null);
    const bodyRef = useRef(null);
    return (
      <StandingPanel
        identity="panel"
        title="Details"
        surfaceRef={surfaceRef}
        bodyRef={bodyRef}
        findReturnTarget={() => null}
        onClose={onClose}
      >
        <p>Some words</p>
      </StandingPanel>
    );
  }

  function Demo() {
    const [size, setSize] = useState(null);
    window.openDialog = setSize;
    if (size === "standing") return <Panel onClose={() => setSize(null)} />;
    return (
      <Dialog
        open={size !== null}
        size={size ?? undefined}
        onClose={() => setSize(null)}
        title="Rename"
        description={"m".repeat(120)}
        footer={<button>Save</button>}
      >
        {Array.from({ length: 60 }, (_, line) => <p key={line}>Line {line}</p>)}
      </Dialog>
    );
  }
  createRoot(document.getElementById("root")).render(<Demo />);
`;
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 375, height: 812 };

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

async function openPage(viewport, reducedMotion = "no-preference") {
  const page = await ui.openPage('<div id="root"></div>', {
    contextOptions: { viewport, reducedMotion },
    extraCss: ":root { --motion-spatial-default-duration: 60s; }",
  });
  await page.addScriptTag({ content: harness });
  return page;
}

async function open(page, size = "md") {
  await page.evaluate((name) => window.openDialog(name), size);
  await page.getByRole("dialog").waitFor();
}

const surfaceAt = (page, share) =>
  page.evaluate((at) => {
    const surface = document.querySelector(".dialog-surface");
    const motions = surface.getAnimations();
    for (const motion of motions) {
      motion.pause();
      motion.currentTime = motion.effect.getComputedTiming().endTime * at;
    }
    const { left, top, width, bottom, height } = surface.getBoundingClientRect();
    const { opacity } = getComputedStyle(surface);
    return {
      motions: motions.length,
      opacity: Number(opacity),
      left,
      width,
      bottom,
      centre: [left + width / 2, top + height / 2],
    };
  }, share);
const closing = (page) => page.locator("[data-closing]");

async function closeByScrim(page) {
  await page.mouse.click(5, 5);
  await expect.poll(() => closing(page).count()).toBe(1);
}

describe("Dialogs in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("scales and fades a centred dialog in and out at each size on a desktop", async () => {
    const page = await openPage(DESKTOP);
    const widths = [];
    for (const size of ["sm", "md", "lg", "xl"]) {
      await open(page, size);
      const opening = await surfaceAt(page, 0.05);
      await finishMotions(page);
      const rest = await surfaceAt(page, 1);
      await closeByScrim(page);
      const leaving = await surfaceAt(page, 0.05);
      const gone = await surfaceAt(page, 0.999);
      for (const moving of [opening, leaving]) {
        expect(moving.width).toBeLessThan(rest.width);
        expect(moving.opacity).toBeGreaterThan(0);
        expect(moving.opacity).toBeLessThan(1);
      }
      expect(gone.opacity).toBeLessThan(0.05);
      for (const { centre } of [opening, rest, leaving]) {
        expect(centre[0]).toBeCloseTo(DESKTOP.width / 2, 0);
        expect(centre[1]).toBeCloseTo(DESKTOP.height / 2, 0);
      }
      widths.push(rest.width);
      await finishMotions(page);
      await expect.poll(() => closing(page).count()).toBe(0);
    }
    expect(new Set(widths).size).toBe(4);
    expect(widths).toEqual([...widths].sort((a, b) => a - b));
  });

  it("slides a full-width sheet from the bottom edge on a phone, without fading it", async () => {
    const page = await openPage(PHONE);
    await open(page);
    const opening = await surfaceAt(page, 0.05);
    await finishMotions(page);
    const rest = await surfaceAt(page, 1);
    await closeByScrim(page);
    const leaving = await surfaceAt(page, 0.05);
    for (const moving of [opening, leaving]) {
      expect(moving.bottom).toBeGreaterThan(PHONE.height);
      expect(moving.opacity).toBe(1);
    }
    for (const { left, width } of [opening, rest, leaving]) {
      expect([left, width]).toEqual([0, PHONE.width]);
    }
    expect(rest.bottom).toBeCloseTo(PHONE.height, 0);
    await finishMotions(page);
    await expect.poll(() => closing(page).count()).toBe(0);
  });

  it.each([
    ["phone", PHONE],
    ["desktop", DESKTOP],
  ])("keeps the title and actions in view while long content scrolls on a %s", async (_, size) => {
    const page = await openPage(size);
    await open(page);
    await finishMotions(page);
    const lastLine = page.getByText("Line 59");
    const visible = (locator) =>
      locator.evaluate((el) => {
        const { left, top, width, height } = el.getBoundingClientRect();
        return el.contains(document.elementFromPoint(left + width / 2, top + height / 2));
      });
    expect(await visible(lastLine)).toBe(false);
    await page.getByText("Line 0").hover();
    await page.mouse.wheel(0, 10_000);
    await expect.poll(() => visible(lastLine)).toBe(true);
    expect(await visible(page.getByRole("heading", { name: "Rename" }))).toBe(true);
    expect(await visible(page.getByRole("button", { name: "Save" }))).toBe(true);
  });

  it.each([
    ["phone", PHONE],
    ["desktop", DESKTOP],
  ])("wraps a long unbroken name in the description on a %s", async (_, size) => {
    const page = await openPage(size);
    await open(page, "sm");
    const { scrollWidth, clientWidth } = await page
      .locator("[data-dialog-body]")
      .evaluate(({ scrollWidth, clientWidth }) => ({ scrollWidth, clientWidth }));
    expect(scrollWidth).toBe(clientWidth);
  });

  it("switches between dialog and sheet at once when the window is resized", async () => {
    const page = await openPage(DESKTOP);
    await open(page);
    await finishMotions(page);
    await page.setViewportSize(PHONE);
    await expect.poll(async () => (await surfaceAt(page, 0)).width).toBe(PHONE.width);
    expect((await surfaceAt(page, 0)).bottom).toBeCloseTo(PHONE.height, 0);
    await page.setViewportSize(DESKTOP);
    await expect.poll(async () => (await surfaceAt(page, 0)).width).toBeGreaterThan(PHONE.width);
    expect((await surfaceAt(page, 0)).centre[1]).toBeCloseTo(DESKTOP.height / 2, 0);
  });

  it("turns a standing panel into a sheet with its scrim at once when the window narrows", async () => {
    const page = await openPage({ width: 1280, height: 800 });
    await open(page, "standing");
    await finishMotions(page);
    const scrim = page.locator(".dialog-scrim");
    expect(await scrim.isVisible()).toBe(false);
    await page.setViewportSize({ width: 500, height: 800 });
    await expect.poll(() => scrim.isVisible()).toBe(true);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
  });

  it.each([
    ["phone", PHONE],
    ["desktop", DESKTOP],
  ])("appears and leaves at once under reduced motion on a %s", async (_, size) => {
    const page = await openPage(size, "reduce");
    await open(page);
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator(".dialog-surface").count()).toBe(0);
  });
});
