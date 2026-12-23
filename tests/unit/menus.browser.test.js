import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useRef, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { BackButton, IconButton } from "${ROOT}/src/ui/Button.tsx";
  import { RailTooltip } from "${ROOT}/src/ui/frame/Tooltip.tsx";
  import { MenuItem, MenuLabel, MenuSeparator, Popover } from "${ROOT}/src/ui/Popover.tsx";

  window.pageKeys = [];
  window.addEventListener("keydown", (e) => window.pageKeys.push(e.key));

  function Menu({ name, side, style, updateFound }) {
    const [open, setOpen] = useState(false);
    const [picked, setPicked] = useState("nothing");
    const ref = useRef(null);
    const pick = (what) => () => { setPicked(what); setOpen(false); };
    return (
      <div style={{ position: "fixed", ...style }}>
        <IconButton ref={ref} icon="more_horiz" label={name} onClick={() => setOpen(!open)} />
        <output aria-label={name + " result"}>{picked}</output>
        <Popover open={open} onClose={() => setOpen(false)} anchorRef={ref} side={side}>
          <MenuItem icon="edit" onClick={pick("rename")}>Rename</MenuItem>
          <MenuItem icon="keep" checked onClick={pick("pin")}>Pin to top</MenuItem>
          <MenuItem icon="pause" disabled detail="Nothing to pause" onClick={pick("pause")}>Pause</MenuItem>
          <MenuSeparator />
          <MenuLabel>Elsewhere</MenuLabel>
          <MenuItem icon="open_in_new" href="#providers" onClick={pick("open")}>Open</MenuItem>
          {updateFound && <MenuItem icon="download">Update available</MenuItem>}
          <MenuItem icon="delete" danger onClick={pick("delete")}>Delete</MenuItem>
        </Popover>
      </div>
    );
  }

  function Page() {
    const [updateFound, setUpdateFound] = useState(false);
    const menu = { updateFound };
    return (
      <>
        <Menu {...menu} name="Top start" side="bottom-end" style={{ top: 0, insetInlineStart: 0 }} />
        <Menu {...menu} name="Top end" side="bottom-start" style={{ top: 0, insetInlineEnd: 0 }} />
        <Menu {...menu} name="Bottom start" side="end" style={{ bottom: 0, insetInlineStart: 0 }} />
        <Menu {...menu} name="Bottom end" side="bottom-end" style={{ bottom: 0, insetInlineEnd: 0 }} />
        <div style={{ position: "fixed", top: "40%", left: "50%" }}>
          <BackButton iconOnly destination="All providers" />
        </div>
        <button style={{ position: "fixed", top: "60%", left: "50%" }} onClick={() => setUpdateFound(true)}>
          Find an update
        </button>
        <div style={{ position: "fixed", top: "30%", insetInlineStart: 0 }}>
          <RailTooltip label="Media Providers"><button>Media</button></RailTooltip>
        </div>
      </>
    );
  }
  createRoot(document.getElementById("root")).render(<Page />);
`;

const WIDTHS = [375, 1440];
const HEIGHT = 700;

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

async function openHarness({
  width = 1440,
  theme = "",
  direction = "ltr",
  ...contextOptions
} = {}) {
  const page = await ui.openPage('<div id="root"></div>', {
    rootClass: theme,
    contextOptions: { viewport: { width, height: HEIGHT }, ...contextOptions },
  });
  await page.evaluate((dir) => document.documentElement.setAttribute("dir", dir), direction);
  await page.addScriptTag({ content: harness });
  await trigger(page, "Top start").waitFor();
  return page;
}

const trigger = (page, name) => page.getByRole("button", { name, exact: true });
const menu = (page) => page.getByRole("menu");
const result = (page, name) => page.getByRole("status", { name: `${name} result` });
const focused = (page) =>
  page.evaluate(() => document.activeElement.querySelector(".truncate")?.textContent);
const hint = (page, label) => page.locator(".ui-tooltip:not([data-closing])", { hasText: label });
const settled = async (page) => {
  await page.evaluate(() => document.getAnimations().forEach((motion) => motion.finish()));
};

describe("Menus in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("moves between items with the arrow keys, picks with Enter and keeps the keys from the page", async () => {
    const page = await openHarness();
    await trigger(page, "Top start").focus();
    await page.keyboard.press("Enter");
    await menu(page).waitFor();
    await page.evaluate(() => (window.pageKeys = []));
    expect(await focused(page)).toBe("Rename");
    await page.keyboard.press("ArrowUp");
    expect(await focused(page)).toBe("Delete");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    await page.keyboard.press("ArrowDown");
    expect(await focused(page)).toBe("Pause");
    await page.keyboard.press("Enter");
    expect(await result(page, "Top start").textContent()).toBe("nothing");
    await page.keyboard.press("End");
    await page.keyboard.press("Enter");
    await expect.poll(() => result(page, "Top start").textContent()).toBe("delete");
    await expect.poll(() => menu(page).count()).toBe(0);
    expect(await page.evaluate(() => window.pageKeys)).toEqual([]);
  });

  it("closes on Escape and gives focus back to the trigger", async () => {
    const page = await openHarness();
    const button = trigger(page, "Top start");
    await button.click();
    await menu(page).waitFor();
    expect(await button.getAttribute("aria-expanded")).toBe("true");
    await page.keyboard.press("Escape");
    await expect.poll(() => button.getAttribute("aria-expanded")).toBe("false");
    expect(await button.evaluate((el) => el === document.activeElement)).toBe(true);
  });

  it("is named by its trigger and announces checked and disabled items", async () => {
    const page = await openHarness();
    await trigger(page, "Top start").click();
    await page.getByRole("menu", { name: "Top start" }).waitFor();
    const checked = page.getByRole("menuitemcheckbox", { name: "Pin to top", checked: true });
    expect(await checked.count()).toBe(1);
    const disabled = page.getByRole("menuitem", { name: /^Pause/, disabled: true });
    expect(await disabled.count()).toBe(1);
  });

  it.each(["light", "dark"])(
    "shows a focused row's whole ring above a checked row in %s",
    async (theme) => {
      const page = await openHarness({ theme });
      await trigger(page, "Top start").focus();
      await page.keyboard.press("Enter");
      await menu(page).waitFor();
      await settled(page);
      expect(await focused(page)).toBe("Rename");
      const row = await page.getByRole("menuitem", { name: "Rename" }).boundingBox();
      const ringEdge = (y) =>
        page.screenshot({ clip: { x: row.x + 20, y, width: row.width - 40, height: 2 } });
      const top = await ringEdge(row.y - 4);
      const bottom = await ringEdge(row.y + row.height + 2);
      expect(bottom.equals(top)).toBe(true);
    },
  );

  it.each(WIDTHS)("opens beside its trigger and inside the viewport at %i", async (width) => {
    const page = await openHarness({ width });
    const expected = { "Top start": "below", "Top end": "below", "Bottom end": "above" };
    for (const name of ["Top start", "Top end", "Bottom start", "Bottom end"]) {
      await trigger(page, name).click();
      await menu(page).waitFor();
      await settled(page);
      const box = await menu(page).boundingBox();
      const anchor = await trigger(page, name).boundingBox();
      expect(box.x).toBeGreaterThanOrEqual(8);
      expect(box.y).toBeGreaterThanOrEqual(8);
      expect(box.x + box.width).toBeLessThanOrEqual(width - 8);
      expect(box.y + box.height).toBeLessThanOrEqual(HEIGHT - 8);
      if (expected[name] === "below") expect(box.y).toBeGreaterThan(anchor.y + anchor.height);
      if (expected[name] === "above") expect(box.y + box.height).toBeLessThan(anchor.y);
      await page.keyboard.press("Escape");
      await expect.poll(() => menu(page).count()).toBe(0);
    }
  });

  it.each(WIDTHS)("opens as its mirror image in a right-to-left page at %i", async (width) => {
    const leftToRight = await openHarness({ width });
    const rightToLeft = await openHarness({ width, direction: "rtl" });
    const openedAt = async (page, name) => {
      await trigger(page, name).click();
      await menu(page).waitFor();
      await settled(page);
      const box = await menu(page).evaluate((el) => {
        const { left, right, top } = el.getBoundingClientRect();
        return {
          left,
          right,
          top,
          growsFrom: left + parseFloat(getComputedStyle(el).transformOrigin),
        };
      });
      await page.keyboard.press("Escape");
      await expect.poll(() => menu(page).count()).toBe(0);
      return box;
    };
    for (const name of ["Top start", "Top end", "Bottom start", "Bottom end"]) {
      const box = await openedAt(leftToRight, name);
      const mirrored = await openedAt(rightToLeft, name);
      expect(mirrored.left, name).toBeCloseTo(width - box.right, 0);
      expect(mirrored.right, name).toBeCloseTo(width - box.left, 0);
      expect(mirrored.top, name).toBeCloseTo(box.top, 0);
      expect(mirrored.growsFrom, name).toBeCloseTo(width - box.growsFrom, 0);
    }
  });

  it.each(["Bottom start", "Bottom end"])(
    "stays inside the viewport and off its trigger when %s gains an item while open",
    async (name) => {
      const page = await openHarness();
      await trigger(page, name).click();
      await menu(page).waitFor();
      await settled(page);
      const before = await menu(page).boundingBox();
      await page.getByRole("button", { name: "Find an update" }).dispatchEvent("click");
      await page.getByRole("menuitem", { name: "Update available" }).waitFor();
      await expect
        .poll(async () => {
          const box = await menu(page).boundingBox();
          return { grew: box.height > before.height, bottom: box.y + box.height };
        })
        .toEqual({ grew: true, bottom: before.y + before.height });
    },
  );

  it("grows from its trigger, and switches instantly under reduced motion", async () => {
    const motions = async (reducedMotion) => {
      const page = await openHarness({ reducedMotion });
      await trigger(page, "Bottom end").click();
      return menu(page).evaluate((el) => {
        const [x, y] = getComputedStyle(el).transformOrigin.split(" ").map(parseFloat);
        const names = el.getAnimations().map((motion) => motion.animationName);
        return { names, fromCorner: x > el.offsetWidth / 2 && y === el.offsetHeight };
      });
    };
    expect(await motions("no-preference")).toEqual({
      names: ["anchored-fade-in", "popover-grow"],
      fromCorner: true,
    });
    expect((await motions("reduce")).names).toEqual([]);
  });
});

describe("Icon button tooltips in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  const LABEL = "Back to All providers";

  it("shows on hover and on keyboard focus, and Escape hides it", async () => {
    const page = await openHarness();
    const back = trigger(page, LABEL);
    await back.hover();
    await hint(page, LABEL).waitFor();
    await page.mouse.move(5, 300);
    await expect.poll(() => page.locator(".ui-tooltip").count()).toBe(0);
    await trigger(page, "Bottom end").focus();
    await page.keyboard.press("Tab");
    await hint(page, LABEL).waitFor();
    expect(await back.evaluate((el) => el === document.activeElement)).toBe(true);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.locator(".ui-tooltip").count()).toBe(0);
  });

  it.each(WIDTHS)("opens left of the rail in a right-to-left page at %i", async (width) => {
    const page = await openHarness({ width, direction: "rtl" });
    const railItem = trigger(page, "Media");
    await railItem.hover();
    await hint(page, "Media Providers").waitFor();
    await settled(page);
    const tooltip = await hint(page, "Media Providers").boundingBox();
    const anchor = await railItem.boundingBox();
    expect(tooltip.x).toBeGreaterThanOrEqual(8);
    expect(tooltip.x + tooltip.width).toBeLessThanOrEqual(anchor.x);
    expect(tooltip.y + tooltip.height / 2).toBeCloseTo(anchor.y + anchor.height / 2, 0);
  });

  it("names the button once to a screen reader and leaves no browser title", async () => {
    const page = await openHarness();
    await trigger(page, LABEL).hover();
    await hint(page, LABEL).waitFor();
    expect((await page.locator("body").ariaSnapshot()).split(LABEL)).toHaveLength(2);
    expect(await page.locator("[title]").count()).toBe(0);
  });

  it("stays hidden while the button's own menu is open", async () => {
    const page = await openHarness();
    const button = trigger(page, "Top start");
    await button.click();
    await menu(page).waitFor();
    await page.mouse.move(700, 600);
    await button.hover();
    await menu(page).getByText("Rename").hover();
    await button.hover();
    expect(await hint(page, "Top start").count()).toBe(0);
  });

  it("never shows on touch", async () => {
    const page = await openHarness({ width: 375, hasTouch: true, isMobile: true });
    await trigger(page, LABEL).tap();
    await trigger(page, "Top start").tap();
    await menu(page).waitFor();
    await page.keyboard.press("Escape");
    await expect.poll(() => menu(page).count()).toBe(0);
    expect(await page.locator(".ui-tooltip").count()).toBe(0);
  });
});
