import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");

let ui;
let harness;

beforeAll(async () => {
  harness = bundleHarness(`
    import React, { useState } from "react";
    import { createRoot } from "react-dom/client";
    import { SettingRow, SettingsSection } from "${ROOT}/src/ui/SettingRow.tsx";
    import { Switch } from "${ROOT}/src/ui/Switch.tsx";

    window.toggles = [];
    window.linkClicks = 0;

    function Row({ title, disabled, on = false }) {
      const [checked, setChecked] = useState(on);
      const onChange = (next) => {
        window.toggles.push([title, next]);
        setChecked(next);
      };
      const follow = (event) => {
        event.preventDefault();
        window.linkClicks += 1;
      };
      return (
        <SettingRow
          title={title}
          hint={<>Ask for a password first. <a href="#docs" onClick={follow}>Docs for {title}</a></>}
          toggle={{ checked, onChange, disabled }}
        />
      );
    }

    createRoot(document.getElementById("root")).render(
      <SettingsSection id="login" title="Login">
        <Row title="Require login" />
        <Row title="Locked" disabled />
      </SettingsSection>,
    );

    window.showLockedOn = () =>
      createRoot(document.body.appendChild(document.createElement("div"))).render(
        <>
          <Switch label="Alone" checked disabled onChange={() => {}} />
          <Row title="Locked on" on disabled />
        </>,
      );
  `);
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

async function openRows({ width = 1440, hasTouch = false, theme = "" } = {}) {
  const page = await ui.openPage('<div id="root" style="padding: 20px"></div>', {
    rootClass: theme,
    contextOptions: { viewport: { width, height: 800 }, hasTouch, reducedMotion: "reduce" },
  });
  await page.addScriptTag({ content: harness });
  return page;
}

const rowSwitch = (page, name) => page.getByRole("switch", { name, exact: true });
const toggles = (page) => page.evaluate(() => window.toggles);

const pseudoOpacity = (locator, pseudo) =>
  locator.evaluate((el, name) => Number(getComputedStyle(el, name).opacity), pseudo);

describe("a settings row with a switch in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([
    [375, true],
    [1440, false],
  ])("toggles once from anywhere on the row at %i", async (width, hasTouch) => {
    const page = await openRows({ width, hasTouch });
    const row = await rowSwitch(page, "Require login").boundingBox();
    const title = await page.getByText("Require login", { exact: true }).boundingBox();
    const hint = await page.getByText("Ask for a password first").first().boundingBox();
    const points = [
      [title.x + 4, title.y + title.height / 2],
      [hint.x + 4, hint.y + 4],
      [row.x + 4, row.y + 4],
      [row.x + row.width - 4, row.y + row.height - 4],
      [row.x + row.width - 24, row.y + row.height / 2],
    ];
    for (const [x, y] of points) {
      if (hasTouch) await page.touchscreen.tap(x, y);
      else await page.mouse.click(x, y);
    }
    expect(await toggles(page)).toEqual(
      points.map((_, index) => ["Require login", index % 2 === 0]),
    );
    await page.context().close();
  });

  it("is one switch, described by its hint, that the keyboard toggles", async () => {
    const page = await openRows();
    expect(await page.getByRole("switch").count()).toBe(2);
    const control = page.getByRole("switch", {
      name: "Require login",
      description: "Ask for a password first. Docs for Require login",
      exact: true,
    });
    await page.keyboard.press("Tab");
    await page.keyboard.press("Space");
    expect(await control.getAttribute("aria-checked")).toBe("true");
    expect(await toggles(page)).toEqual([["Require login", true]]);
    await page.context().close();
  });

  it("lays hover, press and the focus ring over the whole row, but not for its link", async () => {
    const page = await openRows();
    const control = rowSwitch(page, "Require login");

    await page.getByRole("link", { name: "Docs for Require login" }).hover();
    expect(await pseudoOpacity(control, "::after")).toBe(0);

    await control.hover({ position: { x: 20, y: 20 } });
    const hovered = await pseudoOpacity(control, "::after");
    expect(hovered).toBeGreaterThan(0);
    await page.mouse.down();
    expect(await pseudoOpacity(control, "::after")).toBeGreaterThan(hovered);
    await page.mouse.up();

    await page.keyboard.press("Tab");
    expect(await pseudoOpacity(control, "::before")).toBe(0);
    await page.keyboard.press("Shift+Tab");
    expect(await pseudoOpacity(control, "::before")).toBe(1);

    const ring = await control.evaluate((el) => {
      const box = el.getBoundingClientRect();
      const labelled = (attribute) =>
        document.getElementById(el.getAttribute(attribute)).getBoundingClientRect();
      const panel = el.closest("section > div").getBoundingClientRect();
      const layer = getComputedStyle(el, "::before");
      const top = box.top + Number.parseFloat(layer.top);
      const bottom = box.bottom - Number.parseFloat(layer.bottom);
      return {
        aroundText:
          top < labelled("aria-labelledby").top && bottom > labelled("aria-describedby").bottom,
        insidePanel: box.left > panel.left && box.right < panel.right && top > panel.top,
      };
    });
    expect(ring).toEqual({ aroundText: true, insidePanel: true });
    await page.context().close();
  });

  it.each(["", "dark"])("greys a disabled switch that is on like one alone (%s)", async (theme) => {
    const page = await openRows({ theme });
    await page.evaluate(() => window.showLockedOn());
    const lookOf = (track) =>
      track.evaluate((el) => {
        const { backgroundColor, borderTopColor } = getComputedStyle(el);
        const thumb = getComputedStyle(el.lastElementChild.lastElementChild).backgroundColor;
        return { backgroundColor, borderTopColor, thumb };
      });
    const control = rowSwitch(page, "Locked on");
    const alone = await lookOf(rowSwitch(page, "Alone"));
    expect(await lookOf(control.locator(":scope > span"))).toEqual(alone);
    const opacityOf = (locator) => locator.evaluate((el) => Number(getComputedStyle(el).opacity));
    expect(await opacityOf(control)).toBe(1);
    expect(await opacityOf(control.locator("xpath=following-sibling::div"))).toBe(
      await opacityOf(rowSwitch(page, "Locked")),
    );
    await page.context().close();
  });

  it("fades a disabled row's text and switch alike and ignores clicks, but not on its link", async () => {
    const page = await openRows();
    const control = rowSwitch(page, "Locked");
    const box = await control.boundingBox();
    await page.mouse.click(box.x + box.width / 2, box.y + 6);
    await page.mouse.click(box.x + box.width - 24, box.y + box.height / 2);
    expect(await pseudoOpacity(control, "::after")).toBe(0);
    expect(await toggles(page)).toEqual([]);

    const { text, mark } = await control.evaluate((el) => ({
      text: Number(getComputedStyle(el.nextElementSibling).opacity),
      mark: Number(getComputedStyle(el).opacity),
    }));
    expect(mark).toBeLessThan(1);
    expect(text).toBe(mark);

    await page.getByRole("link", { name: "Docs for Locked" }).click();
    await page.getByRole("link", { name: "Docs for Require login" }).click();
    expect(await page.evaluate(() => window.linkClicks)).toBe(2);
    expect(await toggles(page)).toEqual([]);
    await page.context().close();
  });
});
