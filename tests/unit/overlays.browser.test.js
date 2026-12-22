import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useRef, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Dialog } from "${ROOT}/src/ui/Dialog.tsx";
  import { MenuItem, Popover } from "${ROOT}/src/ui/Popover.tsx";
  import { RailTooltip } from "${ROOT}/src/ui/frame/Tooltip.tsx";

  function Demo() {
    const [first, setFirst] = useState(false);
    const [opens, setOpens] = useState(0);
    const [twin, setTwin] = useState(null);
    const [menu, setMenu] = useState(false);
    const [saves, setSaves] = useState(0);
    const [railMenu, setRailMenu] = useState(false);
    const trigger = useRef(null);
    const railTrigger = useRef(null);
    return (
      <>
        <button onClick={() => { setFirst(true); setOpens(opens + 1); }}>Open first</button>
        <button onClick={() => setTwin("left")}>Open left twin</button>
        <button onClick={() => setTwin("right")}>Open right twin</button>
        <Dialog open={twin === "left"} onClose={() => setTwin(null)} title="Twin" />
        <Dialog open={twin === "right"} onClose={() => setTwin(null)} title="Twin" />
        <nav style={{ width: "fit-content" }}>
          <RailTooltip label="Hint">
            <button ref={railTrigger} onClick={() => setRailMenu(!railMenu)}>Rail menu</button>
          </RailTooltip>
        </nav>
        <Popover open={railMenu} onClose={() => setRailMenu(false)} anchorRef={railTrigger}>
          <MenuItem onClick={() => setRailMenu(false)}>Pick</MenuItem>
        </Popover>
        {first && (
          <Dialog open identity="first" onClose={() => setFirst(false)} title={"First " + opens}>
            <p>Some words</p>
            <button onClick={() => setSaves(saves + 1)}>Save</button>
            <output>{saves}</output>
            <button ref={trigger} onClick={() => setMenu(!menu)}>Menu</button>
            <Popover open={menu} onClose={() => setMenu(false)} anchorRef={trigger} side="right">
              <MenuItem>Rename</MenuItem>
              <MenuItem>Copy</MenuItem>
            </Popover>
          </Dialog>
        )}
      </>
    );
  }
  createRoot(document.getElementById("root")).render(<Demo />);
`;

let ui;
let harness;

beforeAll(async () => {
  const launching = launchUiBrowser();
  const cache = path.join(ROOT, "node_modules/.cache");
  fs.mkdirSync(cache, { recursive: true });
  const dir = fs.mkdtempSync(path.join(cache, "overlays-harness-"));
  try {
    const entry = path.join(dir, "entry.tsx");
    fs.writeFileSync(entry, HARNESS);
    const args = ["build", entry, "--target=browser", "--format=iife", "--minify"];
    harness = execFileSync("bun", args, { cwd: ROOT, encoding: "utf8", maxBuffer: 2 ** 24 });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  ui = await launching;
});

afterAll(async () => {
  await ui?.close();
});

async function openDialog({ reducedMotion = "no-preference", slowClose = false } = {}) {
  const page = await ui.openPage('<div id="root"></div>', {
    contextOptions: { reducedMotion, viewport: { width: 1280, height: 720 } },
    extraCss: slowClose ? ":root { --motion-effects-default-duration: 60s !important; }" : "",
  });
  await page.addScriptTag({ content: harness });
  await page.getByRole("button", { name: "Open first" }).click();
  await page.getByRole("dialog", { name: "First" }).waitFor();
  return page;
}

const openMenu = async (page) => {
  await page.getByRole("button", { name: "Menu", exact: true }).last().click();
  await page.getByRole("button", { name: "Rename" }).waitFor();
};
const focused = (page) => page.evaluate(() => document.activeElement.textContent);
const closing = (page) => page.locator("[data-closing]");
const finishMotions = (page) =>
  page.evaluate(() => document.getAnimations().forEach((motion) => motion.finish()));
const opacityMidway = (page) =>
  page.evaluate(() => {
    const parts = [...document.querySelectorAll("[data-overlay-part]")].filter((part) =>
      part.closest("[data-closing]"),
    );
    return parts.map((part) => {
      const [motion] = part.getAnimations();
      const at = (share) => {
        motion.currentTime = motion.effect.getTiming().duration * share;
        return Number(getComputedStyle(part).opacity);
      };
      return at(0) === 1 && at(0.1) > 0 && at(0.1) < 1;
    });
  });
const dialogs = (page) => page.getByRole("dialog");
const holdMotionsAt = (page, share) =>
  page.evaluate((at) => {
    const parts = [...document.querySelectorAll("[data-overlay-part]")];
    return parts.map((part) => {
      for (const motion of part.getAnimations()) {
        motion.pause();
        motion.currentTime = motion.effect.getTiming().duration * at;
      }
      return Number(getComputedStyle(part).opacity);
    });
  }, share);
const expectPartWayThrough = (opacities, parts) => {
  expect(opacities).toHaveLength(parts);
  for (const opacity of opacities) {
    expect(opacity).toBeGreaterThan(0);
    expect(opacity).toBeLessThan(1);
  }
};
const expectSameOpacities = (actual, expected) => {
  expect(actual).toHaveLength(expected.length);
  actual.forEach((opacity, part) => expect(opacity).toBeCloseTo(expected[part], 3));
};

describe("Overlays in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("fades a closing popover and dialog out before removing them", async () => {
    const page = await openDialog({ slowClose: true });
    await openMenu(page);
    await finishMotions(page);
    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(1);
    expect(await closing(page).textContent()).toContain("Rename");
    expect(await opacityMidway(page)).toEqual([true]);
    await finishMotions(page);
    await expect.poll(() => closing(page).count()).toBe(0);

    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(1);
    expect(await opacityMidway(page)).toEqual([true, true]);
    await finishMotions(page);
    await expect.poll(() => page.getByText("Some words").count()).toBe(0);
  });

  it("removes overlays at once under reduced motion", async () => {
    const page = await openDialog({ reducedMotion: "reduce", slowClose: true });
    await openMenu(page);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.getByText("Rename").count()).toBe(0);
    await page.keyboard.press("Escape");
    await expect.poll(() => page.getByText("Some words").count()).toBe(0);
  });

  it("shows a dialog's popover on top, reachable by Tab, and Escape closes only it", async () => {
    const page = await openDialog();
    await openMenu(page);
    await page.getByRole("button", { name: "Copy" }).click({ trial: true });
    await page.keyboard.press("Tab");
    expect(await focused(page)).toBe("Rename");
    await page.keyboard.press("Shift+Tab");
    expect(await focused(page)).toBe("Copy");
    await page.keyboard.press("Escape");
    await expect.poll(() => page.getByText("Rename").count()).toBe(0);
    expect(await focused(page)).toBe("Menu");
    expect(await dialogs(page).count()).toBe(1);
  });

  it("closes only the popover on a press on the dialog, its controls or its scrim", async () => {
    const page = await openDialog();
    const presses = [
      () => page.getByText("Some words").click(),
      () => page.mouse.click(5, 5),
      () => page.getByRole("button", { name: "Close" }).click(),
      () => page.getByRole("button", { name: "Save" }).click(),
    ];
    for (const press of presses) {
      await openMenu(page);
      await press();
      await expect.poll(() => page.getByText("Rename").count()).toBe(0);
      expect(await focused(page)).toBe("Menu");
      expect(await dialogs(page).count()).toBe(1);
    }
    expect(await page.locator("output").textContent()).toBe("0");
    await page.getByRole("button", { name: "Save" }).click();
    expect(await page.locator("output").textContent()).toBe("1");
    await page.mouse.click(5, 5);
    await expect.poll(() => dialogs(page).count()).toBe(0);
    expect(await focused(page)).toBe("Open first");
  });

  it("acts on a key press after a press that ended away from where it began", async () => {
    const page = await openDialog();
    await openMenu(page);
    await page.getByRole("button", { name: "Save" }).hover();
    await page.mouse.down();
    await page.mouse.move(5, 5);
    await page.mouse.up();
    await expect.poll(() => page.getByText("Rename").count()).toBe(0);
    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Rename" }).waitFor();
  });

  it("shows the rail tooltip when focus returns after Escape, not after a mouse pick", async () => {
    const page = await openDialog();
    await page.keyboard.press("Escape");
    const railButton = page.getByRole("button", { name: "Rail menu" });
    const tooltip = page.getByRole("tooltip");
    await railButton.click();
    await page.getByRole("button", { name: "Pick" }).click();
    await expect.poll(() => page.getByText("Pick").count()).toBe(0);
    expect(await focused(page)).toBe("Rail menu");
    expect(await tooltip.count()).toBe(0);

    await page.keyboard.press("Enter");
    await page.getByRole("button", { name: "Pick" }).waitFor();
    await page.keyboard.press("Tab");
    await page.keyboard.press("Escape");
    await tooltip.waitFor();
    expect(await focused(page)).toBe("Rail menu");
  });

  it("closes an overlay that is still opening from where it is", async () => {
    const page = await openDialog({ slowClose: true });
    const dialogOpening = await holdMotionsAt(page, 0.4);
    expectPartWayThrough(dialogOpening, 2);
    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(1);
    expectSameOpacities(await holdMotionsAt(page, 0), dialogOpening);

    await finishMotions(page);
    await page.getByRole("button", { name: "Open first" }).click();
    await finishMotions(page);
    await openMenu(page);
    const menuOpening = await holdMotionsAt(page, 0.4);
    expect(menuOpening[2]).toBeLessThan(1);
    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(1);
    expect((await holdMotionsAt(page, 0))[2]).toBeCloseTo(menuOpening[2], 3);
  });

  it("reopens a closing overlay from where it is, in place of the closing copy", async () => {
    const page = await openDialog({ slowClose: true });
    await finishMotions(page);
    await openMenu(page);
    await finishMotions(page);
    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(1);
    const [, , menuClosing] = await holdMotionsAt(page, 0.1);
    expectPartWayThrough([menuClosing], 1);
    await openMenu(page);
    const reopenedMenu = await holdMotionsAt(page, 0);
    expect(reopenedMenu).toHaveLength(3);
    expect(reopenedMenu[2]).toBeCloseTo(menuClosing, 3);
    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(1);
    await finishMotions(page);
    await expect.poll(() => closing(page).count()).toBe(0);

    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(1);
    const dialogClosing = await holdMotionsAt(page, 0.1);
    expectPartWayThrough(dialogClosing, 2);
    await page.getByRole("button", { name: "Open first" }).click();
    await dialogs(page).waitFor();
    expectSameOpacities(await holdMotionsAt(page, 0), dialogClosing);
  });

  it("takes over only its own closing copy, not that of another dialog with the same title", async () => {
    const page = await openDialog({ slowClose: true });
    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(1);
    await finishMotions(page);
    await expect.poll(() => closing(page).count()).toBe(0);

    const openTwin = async (side) => {
      await page.getByRole("button", { name: `Open ${side} twin` }).click();
      await page.getByRole("dialog", { name: "Twin" }).waitFor();
    };
    await openTwin("left");
    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(1);
    await openTwin("right");
    expect(await closing(page).count()).toBe(1);

    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(2);
    await openTwin("left");
    expect(await closing(page).count()).toBe(1);
  });

  it("reopens a dialog while it is closing, and the closing one takes no clicks or focus", async () => {
    const page = await openDialog({ slowClose: true });
    await page.keyboard.press("Escape");
    await expect.poll(() => closing(page).count()).toBe(1);
    const tookFocus = await closing(page).evaluate((root) => {
      root.querySelector("button").focus();
      return root.contains(document.activeElement);
    });
    expect(tookFocus).toBe(false);

    await page.getByRole("button", { name: "Open first" }).click();
    await page.getByRole("dialog", { name: "First" }).waitFor();
    await openMenu(page);
    await page.keyboard.press("Escape");
    expect(await focused(page)).toBe("Menu");
    await finishMotions(page);
    await expect.poll(() => closing(page).count()).toBe(0);
    expect(await dialogs(page).count()).toBe(1);
  });
});
