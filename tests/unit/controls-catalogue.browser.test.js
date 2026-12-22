import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { AddButton } from "${ROOT}/src/ui/Button.tsx";
  import { Dialog } from "${ROOT}/src/ui/Dialog.tsx";
  import { Field, SearchInput } from "${ROOT}/src/ui/Field.tsx";
  import { Segmented } from "${ROOT}/src/ui/Segmented.tsx";

  const options = ["Day", "Last seven days", "Month", "Quarter", "Everything so far"].map(
    (label) => ({ value: label, label }),
  );

  function Demo() {
    const [period, setPeriod] = useState("Day");
    const [query, setQuery] = useState("");
    const [picking, setPicking] = useState(false);
    window.choose = setPeriod;
    window.pick = () => setPicking(true);
    const search = (
      <SearchInput placeholder="Search" value={query} onChange={(e) => setQuery(e.target.value)} />
    );
    return (
      <div className="p-4" style={{ width: 300 }}>
        <Segmented label="Period" value={period} onChange={setPeriod} options={options} />
        {search}
        <AddButton>Add</AddButton>
        <AddButton size="M">Add</AddButton>
        <AddButton size="M">Add another provider account to this pool</AddButton>
        <Field label="Resets">
          <Segmented
            label="Resets"
            disabled
            value="Daily"
            onChange={() => {}}
            options={["Daily", "Monthly"].map((label) => ({ value: label, label }))}
          />
        </Field>
        <SearchInput disabled aria-label="Locked" value="gpt" onChange={() => {}} />
        <Dialog open={picking} onClose={() => setPicking(false)} title="Pick a model">
          {search}
        </Dialog>
      </div>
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
  const dir = fs.mkdtempSync(path.join(cache, "controls-harness-"));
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

async function openDemo(reducedMotion = "no-preference") {
  const page = await ui.openPage('<div id="root"></div>', {
    contextOptions: { reducedMotion, viewport: { width: 1280, height: 720 } },
  });
  await page.evaluate(() => {
    window.motions = [];
    const record = ({ target, propertyName, animationName }) =>
      window.motions.push(`${target.className} ${propertyName ?? animationName}`);
    document.addEventListener("transitionrun", record);
    document.addEventListener("animationstart", record);
  });
  await page.addScriptTag({ content: harness });
  await page.waitForSelector(".ui-segment-tab");
  return page;
}

const settle = (page) =>
  page.evaluate(() => Promise.all(document.getAnimations().map((a) => a.finished)));

const settledMotions = async (page) => {
  await settle(page);
  return page.evaluate(async () => {
    const nextFrame = () => new Promise(requestAnimationFrame);
    await nextFrame();
    await nextFrame();
    return window.motions
      .splice(0)
      .filter((name) => /^ui-segment-(tab|track|notch)|^ui-search-end/.test(name))
      .sort();
  });
};

const geometry = (page) =>
  page.evaluate(() => {
    const rect = (el) => {
      const { left, right } = el.getBoundingClientRect();
      return { left: Math.round(left), right: Math.round(right) };
    };
    return {
      view: rect(document.querySelector(".ui-segmented")),
      tab: rect(document.querySelector(".ui-segment-tab")),
      selected: rect(document.querySelector('[aria-checked="true"]')),
    };
  });

describe("Catalogue controls in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("slides and resizes the tab to a segment chosen off-screen and scrolls it into view", async () => {
    const page = await openDemo();
    expect(await settledMotions(page)).toEqual([]);
    const before = await geometry(page);
    expect(before.tab).toEqual(before.selected);

    await page.evaluate(() => window.choose("Everything so far"));
    await page.waitForSelector('[aria-checked="true"]:last-child');
    expect(await settledMotions(page)).toEqual([
      "ui-segment-notch ui-segment-stretch",
      "ui-segment-tab translate",
      "ui-segment-tab width",
      "ui-segment-track translate",
    ]);
    const after = await geometry(page);
    expect(after.tab).toEqual(after.selected);
    expect(after.selected.right).toBeLessThanOrEqual(after.view.right);
    expect(after.selected.left).toBeGreaterThanOrEqual(after.view.left);

    await page.evaluate(() => window.choose("Day"));
    await page.waitForSelector('.ui-segment-tab + [aria-checked="true"]');
    await settle(page);
    expect(await geometry(page)).toEqual(before);
    await page.context().close();
  });

  it("tightens the pressed segment and the tab under it", async () => {
    const page = await openDemo("reduce");
    const radii = () =>
      page.evaluate(() =>
        [".ui-segment-tab", '[aria-checked="true"]'].map((selector) =>
          Number.parseFloat(getComputedStyle(document.querySelector(selector)).borderRadius),
        ),
      );
    const rest = await radii();
    await page.hover('[aria-checked="true"]');
    await page.mouse.down();
    const pressed = await radii();
    expect(pressed[0]).toBeLessThan(rest[0]);
    expect(pressed[1]).toBeLessThan(rest[1]);
    await page.mouse.up();
    await page.context().close();
  });

  it("fades Clear in with a value and out without, and takes it off the tab order when empty", async () => {
    const page = await openDemo();
    const clear = page.locator('[aria-label="Clear search"]:enabled');
    expect(await clear.isVisible()).toBe(false);
    await page.fill("input", "gpt");
    expect(await settledMotions(page)).toContain("ui-search-end opacity");
    expect(await clear.isVisible()).toBe(true);
    await clear.click();
    expect(await settledMotions(page)).toContain("ui-search-end opacity");
    expect(await clear.isVisible()).toBe(false);
    await page.context().close();
  });

  it("keeps Tab and Shift+Tab inside a dialog that ends in an empty search", async () => {
    const page = await openDemo("reduce");
    await page.evaluate(() => window.pick());
    const dialog = page.getByRole("dialog");
    const focused = () => page.evaluate(() => document.activeElement.ariaLabel);
    await dialog.waitFor();
    expect(await focused()).toBe("Search");

    await page.keyboard.press("Tab");
    expect(await focused()).toBe("Close");
    await page.keyboard.press("Shift+Tab");
    expect(await focused()).toBe("Search");

    await dialog.getByLabel("Search", { exact: true }).fill("gpt");
    await page.keyboard.press("Tab");
    expect(await focused()).toBe("Clear search");
    await page.keyboard.press("Tab");
    expect(await focused()).toBe("Close");
    await page.keyboard.press("Shift+Tab");
    expect(await focused()).toBe("Clear search");
    await page.context().close();
  });

  it("switches the tab, the scroll and Clear instantly under reduced motion", async () => {
    const page = await openDemo("reduce");
    await page.evaluate(() => window.choose("Everything so far"));
    await page.waitForSelector('[aria-checked="true"]:last-child');
    await page.fill("input", "gpt");
    expect(await settledMotions(page)).toEqual([]);
    const { tab, selected, view } = await geometry(page);
    expect(tab).toEqual(selected);
    expect(selected.right).toBeLessThanOrEqual(view.right);
    await page.context().close();
  });

  it("announces a Segmented and its segments by name, also inside a Field, and fades it whole when disabled", async () => {
    const page = await openDemo("reduce");
    const resets = page.getByRole("radiogroup", { name: "Resets", exact: true });
    const daily = resets.getByRole("radio", { name: "Daily", exact: true });
    expect(await daily.isDisabled()).toBe(true);
    const opacities = await daily.evaluate((segment) => {
      const track = segment.closest(".ui-segmented");
      return [track, segment].map((el) => getComputedStyle(el).opacity);
    });
    expect(Number(opacities[0])).toBeLessThan(1);
    expect(opacities[1]).toBe("1");
    await page.context().close();
  });

  it("skips Clear and fades it once in a disabled search", async () => {
    const page = await openDemo("reduce");
    const clear = page.locator('.ui-search:has([aria-label="Locked"]) button');
    expect(await clear.isVisible()).toBe(true);
    expect(await clear.isDisabled()).toBe(true);
    const inherited = await clear.evaluate((button) => [
      getComputedStyle(button).opacity,
      getComputedStyle(button.closest(".ui-search-end")).opacity,
    ]);
    expect(inherited).toEqual(["1", "1"]);
    await page.context().close();
  });

  it("wraps AddButton's long label inside the button", async () => {
    const page = await openDemo("reduce");
    const { oneLine, wrapped, clipped } = await page.evaluate(() => {
      const [, short, long] = document.querySelectorAll(".ui-button-add");
      const label = long.querySelector(".wrap-anywhere");
      return {
        oneLine: short.querySelector(".wrap-anywhere").offsetHeight,
        wrapped: label.offsetHeight,
        clipped: label.offsetHeight > long.clientHeight || label.scrollWidth > label.clientWidth,
      };
    });
    expect(wrapped).toBeGreaterThan(oneLine);
    expect(clipped).toBe(false);
    await page.context().close();
  });

  it("draws AddButton dashed across its container, taller at M", async () => {
    const page = await openDemo("reduce");
    const [s, m] = await page.evaluate(() =>
      [...document.querySelectorAll(".ui-button-add")].map((el) => ({
        style: getComputedStyle(el).borderTopStyle,
        fills: el.offsetWidth === el.parentElement.querySelector(".ui-segmented").offsetWidth,
        height: el.offsetHeight,
      })),
    );
    for (const button of [s, m]) expect(button).toMatchObject({ style: "dashed", fills: true });
    expect(m.height).toBeGreaterThan(s.height);
    await page.context().close();
  });
});
