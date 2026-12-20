import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import tailwindcss from "@tailwindcss/postcss";
import postcss from "postcss";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");

let browser;
let compiledCss;
let harnessBundle;

beforeAll(async () => {
  const input = `@import "tailwindcss" source("${ROOT}/src/ui");\n${read("src/app/elizabeth.css")}\n${read("src/ui/states.css")}`;
  const result = await postcss([tailwindcss()]).process(input, {
    from: path.join(ROOT, "src/app/globals.css"),
  });
  compiledCss = result.css;

  const cacheRoot = path.join(ROOT, "node_modules/.cache");
  fs.mkdirSync(cacheRoot, { recursive: true });
  const tmpDir = fs.mkdtempSync(path.join(cacheRoot, "choice-harness-"));
  const entry = path.join(tmpDir, "entry.tsx");
  fs.writeFileSync(
    entry,
    `
    import React from "react";
    import { createRoot } from "react-dom/client";
    import { Switch } from "${ROOT}/src/ui/Switch.tsx";
    import { Checkbox } from "${ROOT}/src/ui/Checkbox.tsx";
    import { FilterChip } from "${ROOT}/src/ui/Filter.tsx";

    function ChoiceDemo() {
      const noop = () => {};
      return (
        <div className="flex flex-col gap-6 p-8">
          <div id="switch-row" className="flex gap-4">
            <Switch checked={false} onChange={noop} label="Off" />
            <Switch checked={true} onChange={noop} label="On" />
            <Switch checked={false} disabled onChange={noop} label="Disabled off" />
            <Switch checked={true} disabled onChange={noop} label="Disabled on" />
          </div>
          <div id="checkbox-row" className="flex gap-6">
            <Checkbox label="Normal" checked={false} onChange={noop} />
            <Checkbox label="Mixed" checked={false} indeterminate onChange={noop} />
            <Checkbox label="Invalid" checked={false} invalid onChange={noop} />
            <Checkbox label="Disabled" checked={true} disabled onChange={noop} />
          </div>
          <div id="chip-row" className="flex gap-4">
            <FilterChip label="Model" value="gpt-4o" mono onClear={noop} />
            <FilterChip label="Status" picker onClick={noop} />
            <FilterChip label="Provider" picker expanded onClick={noop} />
          </div>
        </div>
      );
    }

    function MotionDemo() {
      const noop = () => {};
      return (
        <div className="flex gap-4 p-8">
          <Switch checked={true} onChange={noop} label="S" />
          <Checkbox label="C" checked={true} onChange={noop} />
          <FilterChip label="P" picker expanded onClick={noop} />
        </div>
      );
    }

    const demos = { choice: ChoiceDemo, motion: MotionDemo };
    window.mountDemo = (name) => {
      createRoot(document.getElementById("root")).render(React.createElement(demos[name]));
    };
    `,
  );
  try {
    harnessBundle = execFileSync(
      "bun",
      ["build", entry, "--target=browser", "--format=iife", "--minify"],
      {
        cwd: ROOT,
        encoding: "utf8",
        maxBuffer: 16 * 1024 * 1024,
      },
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }

  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function openDemo(
  name,
  { reducedMotion = "no-preference", viewport = { width: 1280, height: 720 } } = {},
) {
  const context = await browser.newContext({ reducedMotion, viewport });
  const page = await context.newPage();
  await page.setContent(
    `<!doctype html><style>${compiledCss}</style><body><div id="root"></div><span id="probe"></span></body>`,
  );
  await page.addScriptTag({ content: harnessBundle });
  await page.evaluate((n) => window.mountDemo(n), name);
  return page;
}

const token = (page, name) =>
  page.evaluate((n) => getComputedStyle(document.documentElement).getPropertyValue(n).trim(), name);

const resolvedColor = (page, value) =>
  page.evaluate((v) => {
    const p = document.getElementById("probe");
    p.style.color = v;
    return getComputedStyle(p).color;
  }, value);

const resolvedPx = (page, value) =>
  page.evaluate((v) => {
    const p = document.getElementById("probe");
    p.style.width = v;
    return parseFloat(getComputedStyle(p).width);
  }, value);

const resolvedSeconds = (page, value) =>
  page.evaluate((v) => {
    const p = document.getElementById("probe");
    p.style.transitionDuration = v;
    return parseFloat(getComputedStyle(p).transitionDuration);
  }, value);

describe("choice controls in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("D1 & D2: Switch sizes, off/on/disabled colours, control-only halo, and pressed thumb enlargement", async () => {
    const page = await openDemo("choice", { reducedMotion: "reduce" });

    const metrics = await page.evaluate(() => {
      const [off, on, disOff, disOn] = [...document.querySelectorAll('button[role="switch"]')];
      const readSwitch = (el) => {
        const knob = el.children[1];
        const halo = knob.children[0];
        const thumb = knob.children[1];
        const cs = getComputedStyle(el);
        return {
          w: el.getBoundingClientRect().width,
          h: el.getBoundingClientRect().height,
          bg: cs.backgroundColor,
          border: cs.borderTopColor,
          color: cs.color,
          thumbW: thumb.getBoundingClientRect().width,
          thumbBg: getComputedStyle(thumb).backgroundColor,
          haloW: halo.getBoundingClientRect().width,
          haloOpacity: Number(getComputedStyle(halo).opacity),
        };
      };
      return {
        off: readSwitch(off),
        on: readSwitch(on),
        disOff: readSwitch(disOff),
        disOn: readSwitch(disOn),
      };
    });

    expect(metrics.off.w).toBe(await resolvedPx(page, "var(--switch-width)"));
    expect(metrics.off.h).toBe(await resolvedPx(page, "var(--switch-height)"));
    expect(metrics.off.thumbW).toBe(await resolvedPx(page, "var(--switch-thumb-off)"));
    expect(metrics.off.haloW).toBe(await resolvedPx(page, "var(--target-dense)"));
    expect(metrics.off.haloOpacity).toBe(0);

    expect(metrics.on.thumbW).toBe(await resolvedPx(page, "var(--switch-thumb-on)"));
    expect(metrics.on.bg).toBe(await resolvedColor(page, "var(--accent)"));
    expect(metrics.on.thumbBg).toBe(await resolvedColor(page, "var(--accent-fg)"));

    expect(metrics.disOn.thumbBg).toBe(await resolvedColor(page, "var(--surface)"));
    expect(metrics.disOff.border).toBe(metrics.disOff.color);
    expect(metrics.disOff.border).not.toBe(metrics.off.border);

    await page.hover('button[aria-label="Off"]');
    const hoverHalo = await page.evaluate(() => {
      const off = document.querySelector('button[aria-label="Off"]');
      return {
        haloOpacity: Number(getComputedStyle(off.children[1].children[0]).opacity),
        rowBg: getComputedStyle(document.getElementById("switch-row")).backgroundColor,
      };
    });
    expect(hoverHalo.haloOpacity).toBeCloseTo(Number(await token(page, "--state-layer-hover")), 2);
    expect(hoverHalo.rowBg).toBe("rgba(0, 0, 0, 0)");

    await page.mouse.down();
    const pressedThumbW = await page.evaluate(() => {
      const off = document.querySelector('button[aria-label="Off"]');
      return off.children[1].children[1].getBoundingClientRect().width;
    });
    expect(pressedThumbW).toBe(await resolvedPx(page, "var(--switch-thumb-pressed)"));
    await page.mouse.up();
    await page.context().close();
  });

  it("D1 & D2: Checkbox looks and control-only hover, focus, and press without row reaction", async () => {
    const page = await openDemo("choice", { reducedMotion: "reduce" });
    const choiceSize = await resolvedPx(page, "var(--choice-size)");
    const disabledAlpha = Number(await token(page, "--disabled-alpha"));

    const state = await page.evaluate(() => {
      const labels = [...document.querySelectorAll("#checkbox-row label")];
      return labels.map((l) => {
        const box = l.querySelector(".ui-control");
        const glyph = box.querySelector(".material-symbols-outlined");
        return {
          w: box.getBoundingClientRect().width,
          h: box.getBoundingClientRect().height,
          bg: getComputedStyle(box).backgroundColor,
          border: getComputedStyle(box).borderTopColor,
          opacity: Number(getComputedStyle(box).opacity),
          glyph: glyph.textContent,
        };
      });
    });

    expect(state[0]).toMatchObject({ w: choiceSize, h: choiceSize, glyph: "check" });
    expect(state[1]).toMatchObject({
      bg: await resolvedColor(page, "var(--accent)"),
      glyph: "remove",
    });
    expect(state[2].border).toBe(await resolvedColor(page, "var(--danger-text)"));
    expect(state[3].opacity).toBeCloseTo(disabledAlpha, 2);
    expect(state[3].bg).not.toBe(await resolvedColor(page, "var(--accent)"));

    const readInteraction = () =>
      page.evaluate(() => {
        const row = document.getElementById("checkbox-row");
        const label = row.querySelector("label");
        const box = label.querySelector(".ui-control");
        const halo = box.children[1];
        return {
          haloOpacity: Number(getComputedStyle(halo).opacity),
          ringOpacity: Number(getComputedStyle(box, "::before").opacity),
          rowBg: getComputedStyle(row).backgroundColor,
          labelBg: getComputedStyle(label).backgroundColor,
        };
      });

    await page.hover("#checkbox-row label");
    const hovered = await readInteraction();
    expect(hovered.haloOpacity).toBeCloseTo(Number(await token(page, "--state-layer-hover")), 2);
    expect(hovered.rowBg).toBe("rgba(0, 0, 0, 0)");
    expect(hovered.labelBg).toBe("rgba(0, 0, 0, 0)");

    await page.mouse.down();
    const pressed = await readInteraction();
    expect(pressed.haloOpacity).toBeCloseTo(Number(await token(page, "--state-layer-pressed")), 2);
    expect(pressed.rowBg).toBe("rgba(0, 0, 0, 0)");
    await page.mouse.up();

    await page.mouse.move(0, 0);
    await page.keyboard.press("Tab");
    await page.evaluate(() => document.querySelector("#checkbox-row input").focus());
    await page.keyboard.press("Shift+Tab");
    await page.keyboard.press("Tab");
    const focused = await readInteraction();
    expect(focused.ringOpacity).toBe(1);
    expect(focused.haloOpacity).toBeCloseTo(Number(await token(page, "--state-layer-focus")), 2);
    expect(focused.rowBg).toBe("rgba(0, 0, 0, 0)");
    await page.context().close();
  });

  it("D4: FilterChip keeps its fill under hover and turns its picker arrow when open", async () => {
    const page = await openDemo("choice", { reducedMotion: "reduce" });

    const chipHover = await page.evaluate(() => {
      const [onChip, closedPicker, openPicker] = [...document.querySelectorAll("#chip-row button")];
      onChip.setAttribute("data-hover", "");
      const closedArrow = closedPicker.querySelector(".material-symbols-outlined");
      const openArrow = openPicker.querySelector(".material-symbols-outlined");
      return {
        bg: getComputedStyle(onChip).backgroundColor,
        layerOpacity: Number(getComputedStyle(onChip, "::after").opacity),
        closedArrowRotate: getComputedStyle(closedArrow).rotate,
        openArrowRotate: getComputedStyle(openArrow).rotate,
      };
    });

    expect(chipHover.bg).toBe(await resolvedColor(page, "var(--accent-soft)"));
    expect(chipHover.layerOpacity).toBeCloseTo(Number(await token(page, "--state-layer-hover")), 2);
    expect(chipHover.closedArrowRotate).toBe("none");
    expect(chipHover.openArrowRotate).toBe("180deg");
    await page.context().close();
  });

  it("D5: normal motion uses spatial.fast and under reduced motion every transition is 0s", async () => {
    const normalPage = await openDemo("motion", { reducedMotion: "no-preference" });
    const spatialFast = await resolvedSeconds(normalPage, "var(--motion-spatial-fast-duration)");
    const normalKnobDur = await normalPage.evaluate(() =>
      parseFloat(
        getComputedStyle(document.querySelector('button[role="switch"]').children[1])
          .transitionDuration,
      ),
    );
    expect(normalKnobDur).toBeCloseTo(spatialFast, 3);
    await normalPage.context().close();

    const reducedPage = await openDemo("motion", { reducedMotion: "reduce" });
    const durations = await reducedPage.evaluate(() =>
      [...document.querySelectorAll("#root button, #root span")].flatMap((el) =>
        getComputedStyle(el).transitionDuration.split(", ").map(parseFloat),
      ),
    );
    expect(durations.length).toBeGreaterThan(0);
    expect(durations.every((s) => s === 0)).toBe(true);
    await reducedPage.context().close();
  });
});
