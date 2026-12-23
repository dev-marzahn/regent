import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import {
  bundleHarness,
  finishMotions,
  ICON_FOOTPRINT_CSS,
  launchUiBrowser,
} from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Dialog } from "${ROOT}/src/ui/Dialog.tsx";
  import { Select } from "${ROOT}/src/ui/Select.tsx";

  function Models({ label }) {
    const [value, setValue] = useState("40");
    return (
      <Select aria-label={label} value={value} onChange={(event) => setValue(event.target.value)}>
        <option value="long">{"a-model-name-without-a-single-space-".repeat(3)}</option>
        {Array.from({ length: 60 }, (_, i) => <option key={i} value={i}>Model {i}</option>)}
      </Select>
    );
  }

  function SavedPick() {
    const [saving, setSaving] = useState(false);
    window.finishSaving = () => setSaving(false);
    return (
      <Select aria-label="Saved" value="pro" busy={saving} onChange={() => setSaving(true)}>
        <option value="pro">Pro</option>
        <option value="starter">Starter</option>
      </Select>
    );
  }

  createRoot(document.getElementById("root")).render(
    <>
      <div style={{ position: "fixed", top: 80, left: 40, width: 200 }}><SavedPick /></div>
      <div style={{ position: "fixed", top: 150, left: 40, width: 110 }}><Models label="Upper" /></div>
      <div style={{ position: "fixed", bottom: 150, left: 40, width: 110 }}><Models label="Lower" /></div>
      <form style={{ position: "fixed", top: 0 }}>
        <Select aria-label="Plan" name="plan" required placeholder="Choose" value="" onChange={() => {}}>
          <option value="pro">Pro</option>
        </Select>
        <button>Save</button>
      </form>
      {window.inDialog && <Dialog open onClose={() => {}} title="Edit"><Models label="Inner" /></Dialog>}
    </>,
  );
`;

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

async function open({ inDialog = false, ...contextOptions } = {}) {
  const page = await ui.openPage('<div id="root"></div>', {
    extraCss: ICON_FOOTPRINT_CSS,
    contextOptions: { viewport: { width: 375, height: 500 }, ...contextOptions },
  });
  await page.evaluate((value) => (window.inDialog = value), inDialog);
  await page.addScriptTag({ content: harness });
  return page;
}

const select = (page, name) => page.getByRole("combobox", { name });

describe("Select's menu in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each(["Upper", "Lower"])(
    "%s field: the menu fits beside it with the chosen row in view",
    async (name) => {
      const page = await open({ reducedMotion: "reduce" });
      await select(page, name).click();
      const field = await page.locator(`.ui-field-box:has([aria-label=${name}])`).boundingBox();
      const menu = await page.getByRole("listbox").boundingBox();
      const chosen = await page.getByRole("option", { selected: true }).boundingBox();

      expect(menu.width).toBeGreaterThan(field.width);
      expect(menu.x + menu.width).toBeLessThan(375);
      if (name === "Upper") expect(menu.y).toBeGreaterThan(field.y + field.height);
      else expect(menu.y + menu.height).toBeLessThan(field.y);
      expect(menu.y).toBeGreaterThan(0);
      expect(menu.y + menu.height).toBeLessThan(500);
      expect(chosen.y).toBeGreaterThanOrEqual(menu.y);
      expect(chosen.y + chosen.height).toBeLessThanOrEqual(menu.y + menu.height);
      const listbox = page.getByRole("listbox");
      expect(await listbox.evaluate((el) => el.scrollWidth - el.clientWidth)).toBe(0);
      await page.context().close();
    },
  );

  it("takes presses above the dialog it was opened from", async () => {
    const page = await open({ inDialog: true });
    await select(page, "Inner").click();
    await finishMotions(page);
    await page.getByRole("option", { name: "Model 41", exact: true }).click();
    expect(await select(page, "Inner").textContent()).toBe("Model 41");
    expect(await page.getByRole("dialog").count()).toBe(1);
    await page.context().close();
  });

  it("moves in and out, but not under reduced motion", async () => {
    for (const reducedMotion of ["no-preference", "reduce"]) {
      const page = await open({ reducedMotion });
      const motions = () =>
        page.evaluate(() => {
          const menu = document.querySelector("[role=listbox]");
          return menu ? menu.getAnimations().length : 0;
        });
      const expected = reducedMotion === "reduce" ? 0 : 2;
      await select(page, "Upper").focus();
      await page.keyboard.press("Enter");
      expect(await motions()).toBe(expected);
      await page.keyboard.press("Escape");
      expect(await motions()).toBe(expected);
      await page.context().close();
    }
  });

  it("keeps the keyboard's highlight when the list scrolls under a resting pointer", async () => {
    const page = await open({ reducedMotion: "reduce" });
    await select(page, "Upper").click();
    const menu = await page.getByRole("listbox").boundingBox();
    await page.mouse.move(menu.x + 40, menu.y + 40, { steps: 3 });
    for (let step = 0; step < 15; step += 1) await page.keyboard.press("ArrowDown");
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
    const highlighted = page.locator("[role=option]:is([data-focus], [data-hover])");
    expect(await highlighted.count()).toBe(1);
    expect(await highlighted.getAttribute("data-focus")).toBe("true");
    await page.context().close();
  });

  it.each(["ArrowDown", "ArrowUp"])("%s shows one whole outline while it scrolls", async (key) => {
    const page = await open();
    await select(page, "Upper").focus();
    await page.keyboard.press("Enter");
    await finishMotions(page);
    for (let step = 0; step < 15; step += 1) await page.keyboard.press(key);
    const { above, below, outline, fading } = await page.evaluate(() => {
      const menu = document.querySelector("[role=listbox]");
      const row = menu.querySelector("[data-focus]");
      const top = menu.getBoundingClientRect().top + menu.clientTop;
      const { outlineOffset, outlineWidth } = getComputedStyle(row, "::before");
      return {
        above: row.getBoundingClientRect().top - top,
        below: top + menu.clientHeight - row.getBoundingClientRect().bottom,
        outline: parseFloat(outlineOffset) + parseFloat(outlineWidth),
        fading: menu
          .getAnimations({ subtree: true })
          .filter(({ effect }) => effect.pseudoElement === "::before").length,
      };
    });
    expect(outline).toBeGreaterThan(0);
    expect(Math.min(above, below)).toBeGreaterThanOrEqual(outline - 0.5);
    expect(fading).toBe(0);
    await page.context().close();
  });

  it("keeps its focus and focus edge while a pick is saved, wherever it is clicked", async () => {
    const page = await open();
    const field = select(page, "Saved");
    const box = page.locator(".ui-field-box:has([aria-label=Saved])");
    const edge = () => box.evaluate((el) => getComputedStyle(el).boxShadow);
    const focused = () => field.evaluate((el) => el === document.activeElement);
    const settle = () =>
      box.evaluate((el) => Promise.all(el.getAnimations().map((motion) => motion.finished)));
    await field.focus();
    await settle();
    const idleEdge = await edge();
    expect(idleEdge).toContain("inset");

    for (const key of ["Enter", "ArrowDown", "Enter"]) await page.keyboard.press(key);
    await page.locator("button[aria-label=Saved][aria-busy=true]").waitFor();
    await page.getByRole("listbox").waitFor({ state: "detached" });
    await settle();
    expect(await edge()).toBe(idleEdge);

    const { width, height } = await box.boundingBox();
    const spinner = { x: width - 22, y: height / 2 };
    for (const position of [{ x: 20, y: height / 2 }, spinner]) {
      await box.click({ position });
      expect(await focused()).toBe(true);
      expect(await page.getByRole("listbox").count()).toBe(0);
    }
    await page.evaluate(() => window.finishSaving());
    await page.locator("button[aria-label=Saved]:not([aria-busy])").waitFor();
    expect(await focused()).toBe(true);
    await page.context().close();
  });

  it("stops a form without a required choice and opens from there", async () => {
    const page = await open();
    await page.getByRole("button", { name: "Save" }).click();
    await page.keyboard.press("ArrowDown");
    expect(await page.getByRole("option").textContent()).toContain("Pro");
    await page.context().close();
  });
});
