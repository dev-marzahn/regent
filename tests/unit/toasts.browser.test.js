import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, finishMotions, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useRef, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { useNotificationStore } from "${ROOT}/src/store/notificationStore.js";
  import { Dialog } from "${ROOT}/src/ui/Dialog.tsx";
  import { MenuItem, Popover } from "${ROOT}/src/ui/Popover.tsx";
  import { Toasts } from "${ROOT}/src/ui/frame/Toasts.tsx";

  window.notify = useNotificationStore.getState();

  function Demo() {
    const [dialog, setDialog] = useState(false);
    const [menu, setMenu] = useState(false);
    const trigger = useRef(null);
    return (
      <>
        <button onClick={() => setDialog(true)}>Open dialog</button>
        <Dialog open={dialog} onClose={() => setDialog(false)} title="Settings">
          <button ref={trigger} onClick={() => setMenu(!menu)}>Menu</button>
          <Popover open={menu} onClose={() => setMenu(false)} anchorRef={trigger} side="right">
            <MenuItem>Rename</MenuItem>
          </Popover>
        </Dialog>
        <Toasts />
      </>
    );
  }
  createRoot(document.getElementById("root")).render(<Demo />);
`;
const DESKTOP = { width: 1440, height: 900 };
const MOBILE = { width: 375, height: 812 };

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

async function openPage({ viewport = DESKTOP, reducedMotion = "no-preference" } = {}) {
  const page = await ui.openPage('<div id="root"></div>', {
    contextOptions: { reducedMotion, viewport },
    extraCss: ":root { --motion-snackbar-timeout: 60s !important; }",
  });
  await page.addScriptTag({ content: harness });
  await page.getByRole("button", { name: "Open dialog" }).waitFor();
  return page;
}

const notify = (page, message, kind = "success") =>
  page.evaluate(([k, m]) => window.notify[k](m), [kind, message]);
const snackbar = (page, message) =>
  page.locator(".snackbar-room:not([data-closing]) > .snackbar", { hasText: message });
const dismissOf = (page, message) => snackbar(page, message).getByRole("button");
const leaving = (page) => page.locator(".snackbar-room[data-closing]");
const holdMotionsAt = (page, share) =>
  page.evaluate((at) => {
    for (const motion of document.getAnimations()) {
      motion.pause();
      motion.currentTime = motion.effect.getTiming().duration * at;
    }
  }, share);
const settle = async (page) => {
  await finishMotions(page);
  await expect.poll(() => leaving(page).count()).toBe(0);
};
const gapsOf = async (page, message) => {
  const { x, y, width, height } = await snackbar(page, message).boundingBox();
  const viewport = page.viewportSize();
  return {
    start: x,
    top: y,
    end: viewport.width - x - width,
    bottom: viewport.height - y - height,
  };
};
const expectOnScreen = (gaps) => expect(Math.min(...Object.values(gaps))).toBeGreaterThan(0);
const topOf = async (page, message) => (await gapsOf(page, message)).top;
const focusedText = (page) => page.evaluate(() => document.activeElement.textContent);

async function openDialogMenu(page) {
  await page.getByRole("button", { name: "Open dialog" }).click();
  await page.getByRole("button", { name: "Menu" }).click();
  await page.getByRole("menuitem", { name: "Rename" }).waitFor();
}

describe("Toasts in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("stack at the bottom end from md and at the top centre below, newest nearest the edge", async () => {
    for (const viewport of [DESKTOP, MOBILE]) {
      const page = await openPage({ viewport });
      await notify(page, "Older");
      await notify(page, "Newer");
      await settle(page);
      const older = await gapsOf(page, "Older");
      const newer = await gapsOf(page, "Newer");
      expectOnScreen(older);
      expectOnScreen(newer);
      if (viewport === DESKTOP) {
        expect(newer.end).toBeCloseTo(newer.bottom);
        expect(newer.end).toBeLessThan(newer.start);
        expect(viewport.height - older.bottom).toBeLessThan(newer.top);
      } else {
        expect(newer.start).toBeCloseTo(newer.end);
        expect(newer.top).toBeLessThan(newer.bottom);
        expect(viewport.height - newer.bottom).toBeLessThan(older.top);
      }
    }
  });

  it("stay on screen with long messages, which scroll to their end by wheel and by keyboard", async () => {
    for (const viewport of [DESKTOP, MOBILE, { width: 812, height: 375 }]) {
      const page = await openPage({ viewport });
      for (const name of ["First", "Second", "Third"])
        await notify(page, `${name}\n${"Line: not a proxy\n".repeat(50)}End of list`, "error");
      await settle(page);
      for (const name of ["First", "Second", "Third"]) {
        expectOnScreen(await gapsOf(page, name));
        await dismissOf(page, name).click({ trial: true });
      }
      const words = snackbar(page, "First").locator(".snackbar-words");
      const leftToScroll = () =>
        words.evaluate((el) => el.scrollHeight - el.clientHeight - el.scrollTop);
      expect(await leftToScroll()).toBeGreaterThan(0);
      await words.hover();
      await page.mouse.wheel(0, 100_000);
      await expect.poll(leftToScroll).toBeLessThan(1);

      await dismissOf(page, "First").focus();
      await page.keyboard.press("Shift+Tab");
      await page.keyboard.press("Home");
      await expect.poll(() => words.evaluate((el) => el.scrollTop)).toBe(0);
      await page.keyboard.press("Escape");
      await expect.poll(() => snackbar(page, "First").count()).toBe(0);
      expect(await snackbar(page, "Second").count()).toBe(1);
    }
  });

  it("make their words a tab stop only while they scroll", async () => {
    const page = await openPage({ viewport: MOBILE });
    await notify(page, "Line\n".repeat(12));
    await settle(page);
    const tabStop = () =>
      snackbar(page, "Line")
        .locator(".snackbar-words")
        .evaluate((el) => el.tabIndex);
    expect(await tabStop()).toBe(-1);
    await page.setViewportSize({ width: 812, height: 375 });
    await expect.poll(tabStop).toBe(0);
    await page.setViewportSize(MOBILE);
    await expect.poll(tabStop).toBe(-1);
  });

  it("keep the focus in a dialog when their words are pressed, also when they scroll", async () => {
    const page = await openPage();
    await page.getByRole("button", { name: "Open dialog" }).click();
    await page.getByRole("button", { name: "Menu" }).focus();
    for (const message of ["Saved", "Line\n".repeat(50)]) {
      await notify(page, message);
      await settle(page);
      await snackbar(page, message.trim().split("\n")[0]).locator(".snackbar-words").click();
      expect(await focusedText(page)).toBe("Menu");
    }
  });

  it("slide in from off the screen and leave the same way, above an open dialog", async () => {
    for (const viewport of [DESKTOP, MOBILE]) {
      const page = await openPage({ viewport });
      await openDialogMenu(page);
      await notify(page, "Saved");
      await snackbar(page, "Saved").waitFor({ state: "attached" });
      const offScreen = async (target) => {
        const { y, height } = await target.boundingBox();
        return y >= viewport.height || y + height <= 0;
      };
      await holdMotionsAt(page, 0);
      expect(await offScreen(snackbar(page, "Saved"))).toBe(true);
      await settle(page);
      expect(await offScreen(snackbar(page, "Saved"))).toBe(false);
      await dismissOf(page, "Saved").click();
      await expect.poll(() => leaving(page).count()).toBe(1);
      await holdMotionsAt(page, 0.999);
      expect(await offScreen(leaving(page).locator(".snackbar"))).toBe(true);
      await settle(page);
    }
  });

  it("don't jump when one leaves, even while it is still arriving", async () => {
    for (const viewport of [DESKTOP, MOBILE]) {
      for (const arrived of [0.3, 1]) {
        const page = await openPage({ viewport });
        await notify(page, "Stays");
        await settle(page);
        const alone = await topOf(page, "Stays");
        await notify(page, "Leaves");
        await snackbar(page, "Leaves").waitFor({ state: "attached" });
        await holdMotionsAt(page, arrived);
        const before = await topOf(page, "Stays");
        expect(Math.abs(before - alone)).toBeGreaterThan(5);
        await dismissOf(page, "Leaves").evaluate((button) => button.click());
        await expect.poll(() => leaving(page).count()).toBe(1);
        await holdMotionsAt(page, 0);
        expect(await topOf(page, "Stays")).toBeCloseTo(before, 0);
        await settle(page);
        expect(await topOf(page, "Stays")).toBeCloseTo(alone, 0);
      }
    }
  });

  it("wait while hovered or focused, then leave by themselves", async () => {
    const page = await openPage();
    await page.clock.install();
    await notify(page, "Saved");
    await finishMotions(page);
    const outside = page.getByRole("button", { name: "Open dialog" });
    const staysPastTimeout = async () => {
      await page.clock.runFor(120_000);
      expect(await snackbar(page, "Saved").count()).toBe(1);
    };
    await snackbar(page, "Saved").hover();
    await staysPastTimeout();
    await dismissOf(page, "Saved").focus();
    await page.mouse.move(5, 5);
    await staysPastTimeout();
    await snackbar(page, "Saved").hover();
    await outside.focus();
    await staysPastTimeout();
    await page.mouse.move(5, 5);
    await page.clock.runFor(59_000);
    expect(await snackbar(page, "Saved").count()).toBe(1);
    await page.clock.runFor(1_000);
    await expect.poll(() => snackbar(page, "Saved").count()).toBe(0);
  });

  it("leave an open menu and dialog open on a press or on Escape, and hand focus back", async () => {
    const page = await openPage();
    await openDialogMenu(page);
    await notify(page, "Pressed");
    await notify(page, "Escaped");
    await settle(page);
    const overlaysOpen = async () => {
      expect(await page.getByRole("menuitem", { name: "Rename" }).count()).toBe(1);
      expect(await page.getByRole("dialog").count()).toBe(1);
    };
    await page.getByRole("menuitem", { name: "Rename" }).focus();
    await snackbar(page, "Pressed").getByText("Pressed").click();
    await overlaysOpen();
    expect(await focusedText(page)).toBe("Rename");

    await dismissOf(page, "Pressed").click();
    await expect.poll(() => snackbar(page, "Pressed").count()).toBe(0);
    await overlaysOpen();
    expect(await focusedText(page)).toBe("Rename");

    await dismissOf(page, "Escaped").focus();
    await page.keyboard.press("Escape");
    await expect.poll(() => snackbar(page, "Escaped").count()).toBe(0);
    await overlaysOpen();
    expect(await focusedText(page)).toBe("Rename");
    await page.keyboard.press("Escape");
    await expect.poll(() => page.getByRole("menuitem", { name: "Rename" }).count()).toBe(0);
    expect(await page.getByRole("dialog").count()).toBe(1);
  });

  it("appear and leave at once under reduced motion", async () => {
    const page = await openPage({ reducedMotion: "reduce" });
    await notify(page, "Saved");
    await snackbar(page, "Saved").waitFor();
    expect(await page.evaluate(() => document.getAnimations().length)).toBe(0);
    await dismissOf(page, "Saved").click();
    await expect.poll(() => page.getByText("Saved").count()).toBe(0);
  });
});
