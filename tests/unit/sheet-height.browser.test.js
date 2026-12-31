import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, finishMotions, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Dialog } from "${ROOT}/src/ui/Dialog.tsx";
  import { Field, Input } from "${ROOT}/src/ui/Field.tsx";
  import { ResultNote } from "${ROOT}/src/ui/SettingRow.tsx";
  import { useEndInView } from "${ROOT}/src/ui/useEndInView.ts";

  function Demo() {
    const [open, setOpen] = useState(true);
    const [lines, setLines] = useState(4);
    const [error, setError] = useState();
    const [result, setResult] = useState(null);
    const bodyRef = useEndInView(result?.text ?? null);
    window.showLines = setLines;
    window.showResult = (text) => setResult(text && { tone: "danger", text });
    window.closeSheet = () => setOpen(false);
    const save = <button onClick={() => setError("Enter a name")}>Save</button>;
    const addLines = () => setLines((count) => count + 4);
    return (
      <Dialog open={open} onClose={() => {}} title="Rename" footer={save} bodyProps={{ ref: bodyRef }}>
        <input
          aria-label="Lines"
          onChange={(e) => setLines(Number(e.target.value))}
          onKeyDown={(e) => e.key === "Enter" && addLines()}
        />
        <input aria-label="Time" type="time" defaultValue="09:30" onChange={addLines} />
        <Field label="Name" error={error}><Input /></Field>
        {Array.from({ length: lines }, (_, line) => <p key={line}>Line {line}</p>)}
        <ResultNote result={result} />
      </Dialog>
    );
  }
  createRoot(document.getElementById("root")).render(<Demo />);
`;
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

async function openSheet({
  viewport = PHONE,
  reducedMotion = "no-preference",
  heightMotion = "60s",
} = {}) {
  const page = await ui.openPage('<div id="root"></div>', {
    contextOptions: { viewport, reducedMotion },
    extraCss: `:root { --motion-spatial-default-duration: ${heightMotion}; }`,
  });
  await page.addScriptTag({ content: harness });
  await page.getByRole("dialog").waitFor();
  await finishMotions(page);
  return page;
}

const nextPaint = (page) =>
  page.evaluate(
    () => new Promise((painted) => requestAnimationFrame(() => requestAnimationFrame(painted))),
  );

const show = async (page, lines) => {
  await page.evaluate((count) => window.showLines(count), lines);
  await nextPaint(page);
};

const motionsAt = (page, share) =>
  page.evaluate((at) => {
    const motions = document.querySelector(".dialog-surface").getAnimations();
    for (const motion of motions) {
      motion.pause();
      motion.currentTime = motion.effect.getComputedTiming().endTime * at;
      motion.play();
    }
    return motions.length;
  }, share);

const sheet = (page) =>
  page.evaluate(() => {
    const box = (selector) => document.querySelector(selector).getBoundingClientRect();
    const surface = box(".dialog-surface");
    return {
      top: surface.top,
      bottom: surface.bottom,
      titleInView: box("h2").top >= surface.top,
      footerInView: box("[role=dialog] > :last-child").bottom <= surface.bottom + 1,
    };
  });

describe("A sheet's height in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("moves its top edge, title and footer in view, and turns round where it is", async () => {
    const page = await openSheet();
    const before = await sheet(page);
    await show(page, 12);
    expect((await sheet(page)).top).toBeCloseTo(before.top, 0);
    expect(await motionsAt(page, 0.2)).toBe(1);
    const halfway = await sheet(page);
    expect(halfway.top).toBeLessThan(before.top);
    expect(halfway).toMatchObject({ titleInView: true, footerInView: true });
    expect(halfway.bottom).toBeCloseTo(PHONE.height, 0);

    await show(page, 4);
    expect(Math.abs((await sheet(page)).top - halfway.top)).toBeLessThan(5);
    await finishMotions(page);
    expect((await sheet(page)).top).toBeCloseTo(before.top, 0);
  });

  it("never grows past the greatest height", async () => {
    const page = await openSheet();
    await show(page, 80);
    for (const share of [0.5, 0.6, 0.7, 1]) {
      await motionsAt(page, share);
      expect((await sheet(page)).top).toBeGreaterThanOrEqual(31.5);
    }
  });

  it.each([
    ["under reduced motion", { reducedMotion: "reduce" }],
    ["as a centred dialog", { viewport: { width: 1440, height: 900 } }],
  ])("is at the new height at once %s", async (_, options) => {
    const page = await openSheet(options);
    const before = await sheet(page);
    await show(page, 12);
    expect(await motionsAt(page, 0)).toBe(0);
    expect((await sheet(page)).top).toBeLessThan(before.top);
  });

  it("moves once, to the full height, for an error that opens over several frames", async () => {
    const page = await openSheet();
    const before = await sheet(page);
    await page.getByRole("button", { name: "Save" }).click();
    await page.waitForFunction(() => {
      [window.firstMove] = document.querySelector(".dialog-surface").getAnimations();
      return window.firstMove;
    });
    await page.waitForFunction(() => {
      const support = document.querySelector(".ui-field-support-wrap[data-open]");
      return support?.offsetHeight > 0 && support.getAnimations().length === 0;
    });
    await nextPaint(page);
    const stillFirstMove = () =>
      document.querySelector(".dialog-surface").getAnimations()[0] === window.firstMove;
    expect(await page.evaluate(stillFirstMove)).toBe(true);
    const support = await page.locator(".ui-field-support-wrap").boundingBox();
    await finishMotions(page);
    expect(before.top - (await sheet(page)).top).toBeCloseTo(support.height, 0);
  });

  describe.each([
    ["a sheet", PHONE],
    ["a centred dialog", { width: 1440, height: 900 }],
  ])("with a note in %s", (_, viewport) => {
    const showResult = (page, text) => page.evaluate((next) => window.showResult(next), text);
    const noteStyle = (page) =>
      page.locator(".cf-note").evaluate((note) => {
        const { display, opacity } = getComputedStyle(note);
        return { display, opacity };
      });

    it("closes it in full each time", async () => {
      const page = await openSheet({ viewport, heightMotion: "300ms" });
      const { top } = await sheet(page);
      for (const text of ["Couldn't save", "Couldn't save again"]) {
        await showResult(page, text);
        await expect.poll(() => noteStyle(page)).toEqual({ display: "flex", opacity: "1" });
        await showResult(page, null);
        await expect.poll(() => noteStyle(page)).toEqual({ display: "none", opacity: "0" });
        await expect.poll(async () => (await sheet(page)).top).toBeCloseTo(top, 0);
      }
    });

    it("opens it in full when it comes back while closing", async () => {
      const page = await openSheet({ viewport });
      await showResult(page, "Couldn't save");
      await expect.poll(() => noteStyle(page)).toEqual({ display: "flex", opacity: "1" });
      await finishMotions(page);
      const { top } = await sheet(page);
      await showResult(page, null);
      await expect.poll(() => noteStyle(page)).toEqual({ display: "flex", opacity: "0" });
      await showResult(page, "Couldn't save");
      await expect.poll(() => noteStyle(page)).toEqual({ display: "flex", opacity: "1" });
      await finishMotions(page);
      expect((await sheet(page)).top).toBeCloseTo(top, 0);
    });
  });

  it("starts no motion for a time field, and moves for Enter after typing", async () => {
    const page = await openSheet();
    const before = await sheet(page);
    await page.getByLabel("Time").focus();
    await page.keyboard.press("ArrowUp");
    await nextPaint(page);
    expect(await motionsAt(page, 0)).toBe(0);
    expect((await sheet(page)).top).toBeLessThan(before.top);
    await page.getByLabel("Lines").fill("6");
    await nextPaint(page);
    expect(await motionsAt(page, 0)).toBe(0);
    await page.keyboard.press("Enter");
    await nextPaint(page);
    expect(await motionsAt(page, 0)).toBe(1);
  });

  it("keeps the height it had reached when it closes on the way", async () => {
    const page = await openSheet();
    await show(page, 12);
    await motionsAt(page, 0.2);
    const heightOf = (selector) =>
      page.locator(selector).evaluate((surface) => surface.offsetHeight);
    const reached = await heightOf(".dialog-surface");
    await page.evaluate(() => window.closeSheet());
    await page.locator("[data-closing]").waitFor();
    expect(Math.abs((await heightOf("[data-closing] .dialog-surface")) - reached)).toBeLessThan(5);
    await finishMotions(page);
    await expect.poll(() => page.locator(".dialog-surface").count()).toBe(0);
  });

  it("starts no motion for typing, a shorter window or a scrolling body", async () => {
    const page = await openSheet();
    await page.getByLabel("Lines").fill("80");
    expect(await motionsAt(page, 0)).toBe(0);
    await page.setViewportSize({ ...PHONE, height: 450 });
    expect(await motionsAt(page, 0)).toBe(0);
    await page.getByText("Line 5", { exact: true }).hover();
    await page.mouse.wheel(0, 300);
    await expect
      .poll(() => page.locator("[data-dialog-body]").evaluate((body) => body.scrollTop))
      .toBeGreaterThan(0);
    expect(await motionsAt(page, 0)).toBe(0);
  });
});

describe("An error arriving at a dialog's end", { tags: ["kind/ui", "feature/ui"] }, () => {
  const body = (page) => page.locator("[data-dialog-body]");
  const spaceBelow = (page) =>
    body(page).evaluate((view) => view.scrollHeight - view.clientHeight - view.scrollTop);
  const scrollWithoutMotion = (page) =>
    page.evaluate(() => {
      Element.prototype.scrollTo = function ({ top }) {
        this.scrollTop = top;
      };
    });
  const scrolledTo = (page) => body(page).evaluate((view) => view.scrollTop);
  const jumpToTop = (page) =>
    body(page).evaluate((view) => {
      view.scrollTop = 0;
    });

  async function openWithErrorArriving() {
    const page = await openSheet();
    await scrollWithoutMotion(page);
    await body(page).hover();
    await show(page, 80);
    await page.evaluate(() => window.showResult("Couldn't save"));
    await expect.poll(() => spaceBelow(page)).toBeLessThan(2);
    return page;
  }

  it("stays in view until it has arrived", async () => {
    const page = await openWithErrorArriving();
    await finishMotions(page);
    await nextPaint(page);
    expect(await spaceBelow(page)).toBeLessThan(2);
  });

  it.each([
    ["the wheel", (page) => page.mouse.wheel(0, -5000)],
    ["a press", (page) => page.mouse.down().then(() => jumpToTop(page))],
    ["a key", (page) => page.keyboard.press("PageUp").then(() => jumpToTop(page))],
  ])("leaves the dialog where the reader scrolls it with %s", async (_, scrollToTop) => {
    const page = await openWithErrorArriving();
    await scrollToTop(page);
    await expect.poll(() => scrolledTo(page)).toBe(0);
    await finishMotions(page);
    await nextPaint(page);
    expect(await scrolledTo(page)).toBe(0);
  });
});
