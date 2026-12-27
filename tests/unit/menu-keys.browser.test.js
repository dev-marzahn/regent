import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useRef, useState } from "react";
  import { createRoot } from "react-dom/client";
  import { IconButton } from "${ROOT}/src/ui/Button.tsx";
  import { Dialog } from "${ROOT}/src/ui/Dialog.tsx";
  import { MenuItem, Popover } from "${ROOT}/src/ui/Popover.tsx";

  function MenuBetweenButtons() {
    const [open, setOpen] = useState(false);
    const ref = useRef(null);
    return (
      <>
        <button>Before</button>
        <IconButton ref={ref} icon="more_horiz" label="Menu" onClick={() => setOpen(!open)} />
        <Popover open={open} onClose={() => setOpen(false)} anchorRef={ref}>
          <MenuItem>Rename</MenuItem>
          <MenuItem>Copy</MenuItem>
        </Popover>
        <button>After</button>
      </>
    );
  }

  const content = window.inDialog ? (
    <Dialog open onClose={() => {}} title="Edit"><MenuBetweenButtons /></Dialog>
  ) : (
    <MenuBetweenButtons />
  );
  createRoot(document.getElementById("root")).render(content);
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

describe("Tab in an open menu in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([
    ["on the page", false, "Tab", "After"],
    ["on the page", false, "Shift+Tab", "Before"],
    ["in a dialog", true, "Tab", "After"],
    ["in a dialog", true, "Shift+Tab", "Before"],
  ])("%s (dialog: %s): %s moves to %s", async (_place, inDialog, key, target) => {
    const page = await ui.openPage('<div id="root"></div>');
    await page.evaluate((value) => (window.inDialog = value), inDialog);
    await page.addScriptTag({ content: harness });
    await page.getByRole("button", { name: "Menu", exact: true }).focus();
    await page.keyboard.press("ArrowUp");
    expect(await page.evaluate(() => document.activeElement.textContent)).toContain("Copy");
    await page.keyboard.press(key);
    expect(await page.evaluate(() => document.activeElement.textContent)).toBe(target);
    await expect.poll(() => page.getByRole("menu").count()).toBe(0);
  });
});

describe("Tab in a dialog in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each([
    ["Tab", ["Menu", "After", "Close", "Before"]],
    ["Shift+Tab", ["Close", "After", "Menu", "Before"]],
  ])("%s goes round the dialog's controls", async (key, stops) => {
    const page = await ui.openPage('<button>Page</button><div id="root"></div>');
    await page.evaluate(() => (window.inDialog = true));
    await page.addScriptTag({ content: harness });
    await page.getByRole("button", { name: "Before", exact: true }).focus();
    const visited = [];
    for (const _stop of stops) {
      await page.keyboard.press(key);
      visited.push(
        await page.evaluate(
          () => document.activeElement.ariaLabel ?? document.activeElement.textContent,
        ),
      );
    }
    expect(visited).toEqual(stops);
  });
});
