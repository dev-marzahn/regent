import fs from "node:fs";
import { stripTypeScriptTypes } from "node:module";
import path from "node:path";
import { chromium } from "playwright-core";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const read = (file) => fs.readFileSync(path.join(ROOT, file), "utf8");
const STYLES = `${read("src/app/elizabeth.css")}\n${read("src/ui/states.css")}`;
const GUARD = `${stripTypeScriptTypes(read("src/ui/activation.ts"))}\nwindow.guardActivation = guardActivation;`;

const FIXTURE = `
  <button id="plain" class="ui-control ui-press-shape">Plain</button>
  <button id="other">Other</button>
  <div class="ui-on-inverse"><button id="inverse" class="ui-control">Inverse</button></div>
  <button id="disabled" class="ui-control" disabled>Disabled</button>
  <button id="split" class="ui-control ui-disabled-contained" disabled>Split</button>
  <button id="soft-disabled" class="ui-control" aria-disabled="true">Soft</button>
  <button id="busy" class="ui-control ui-press-shape" aria-busy="true" aria-disabled="true">
    <span class="ui-busy-content">Save changes</span><span class="ui-busy-indicator">…</span>
  </button>
  <label id="field" class="ui-control"><select><option disabled>Pick</option><option>One</option></select></label>
  <span id="probe"></span>
`;

let browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function openFixture(contextOptions = {}) {
  const context = await browser.newContext({ reducedMotion: "reduce", ...contextOptions });
  const page = await context.newPage();
  await page.setContent(`<!doctype html><style>${STYLES}</style><body>${FIXTURE}</body>`);
  await page.addScriptTag({ type: "module", content: GUARD });
  await page.waitForFunction(() => typeof window.guardActivation === "function");
  await page.evaluate(() => {
    window.activations = {};
    for (const button of document.querySelectorAll("button[id]")) {
      window.activations[button.id] = 0;
      button.addEventListener(
        "click",
        window.guardActivation(() => window.activations[button.id]++),
      );
    }
  });
  return page;
}

function controlState(page, id) {
  return page.evaluate((id) => {
    const control = document.getElementById(id);
    const style = getComputedStyle(control);
    const layer = getComputedStyle(control, "::after");
    const ring = getComputedStyle(control, "::before");
    return {
      opacity: Number(style.opacity),
      color: style.color,
      width: control.getBoundingClientRect().width,
      radius: style.borderTopLeftRadius,
      cursor: style.cursor,
      pointerEvents: style.pointerEvents,
      layerOpacity: Number(layer.opacity),
      layerColor: layer.backgroundColor,
      ringOpacity: Number(ring.opacity),
      ringColor: ring.outlineColor,
      ringTransition: ring.transitionDuration,
    };
  }, id);
}

function token(page, name) {
  return page.evaluate(
    (name) => getComputedStyle(document.documentElement).getPropertyValue(name).trim(),
    name,
  );
}

function resolvedColor(page, value) {
  return page.evaluate((value) => {
    const probe = document.getElementById("probe");
    probe.style.color = value;
    return getComputedStyle(probe).color;
  }, value);
}

function resolvedLength(page, value) {
  return page.evaluate((value) => {
    const probe = document.getElementById("probe");
    probe.style.borderTopLeftRadius = value;
    return getComputedStyle(probe).borderTopLeftRadius;
  }, value);
}

const activations = (page, id) => page.evaluate((id) => window.activations[id], id);

describe("shared control states in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("D1: hover and press layers take the content colour, press wins, and release or cancel restores hover or rest", async () => {
    const page = await openFixture();
    const hover = Number(await token(page, "--state-layer-hover"));
    const pressed = Number(await token(page, "--state-layer-pressed"));
    const restRadius = await resolvedLength(page, "var(--radius-medium)");
    const pressRadius = await resolvedLength(page, "var(--radius-small)");

    expect(await controlState(page, "plain")).toMatchObject({
      layerOpacity: 0,
      radius: restRadius,
    });
    await page.hover("#plain");
    const hovered = await controlState(page, "plain");
    expect(hovered).toMatchObject({ layerOpacity: hover, layerColor: hovered.color });

    await page.mouse.down();
    expect(await controlState(page, "plain")).toMatchObject({
      layerOpacity: pressed,
      radius: pressRadius,
    });
    await page.mouse.up();
    expect(await controlState(page, "plain")).toMatchObject({
      layerOpacity: hover,
      radius: restRadius,
    });

    await page.mouse.down();
    await page.hover("#other");
    await page.mouse.up();
    expect(await controlState(page, "plain")).toMatchObject({
      layerOpacity: 0,
      radius: restRadius,
    });
    await page.context().close();
  });

  it("D1: a tap on a touch screen leaves no hover layer behind", async () => {
    const page = await openFixture({ hasTouch: true, isMobile: true });
    await page.tap("#plain");
    await page.focus("#other");
    expect(await activations(page, "plain")).toBe(1);
    expect((await controlState(page, "plain")).layerOpacity).toBe(0);
    await page.context().close();
  });

  it("D1-D3: a disabled option inside an enabled select leaves its control enabled", async () => {
    const page = await openFixture();
    expect(await controlState(page, "field")).toMatchObject({ opacity: 1, pointerEvents: "auto" });
    await page.hover("#field");
    expect((await controlState(page, "field")).layerOpacity).toBe(
      Number(await token(page, "--state-layer-hover")),
    );
    await page.context().close();
  });

  it("D2: keyboard focus shows the outline at once, keeps it through press, and uses inverse-accent on an inverse surface", async () => {
    const page = await openFixture({ reducedMotion: "no-preference" });
    await page.focus("#other");
    await page.keyboard.press("Shift+Tab");
    expect(await controlState(page, "plain")).toMatchObject({
      ringOpacity: 1,
      ringTransition: "0s",
      ringColor: await resolvedColor(page, "var(--accent)"),
    });
    await page.keyboard.down("Space");
    expect((await controlState(page, "plain")).ringOpacity).toBe(1);
    await page.keyboard.up("Space");

    await page.focus("#inverse");
    expect((await controlState(page, "inverse")).ringColor).toBe(
      await resolvedColor(page, "var(--inverse-accent)"),
    );
    await page.context().close();
  });

  it("D3: a disabled control fades whole at disabled-alpha and takes no pointer events", async () => {
    const page = await openFixture();
    const disabledAlpha = Number(await token(page, "--disabled-alpha"));
    for (const id of ["disabled", "soft-disabled"]) {
      expect((await controlState(page, id)).opacity).toBe(disabledAlpha);
      await page.click(`#${id}`, { force: true });
      expect(await activations(page, id)).toBe(0);
    }
    await page.context().close();
  });

  it("D3: a split-disabled button keeps full opacity and greys its content to text at disabled-alpha", async () => {
    const page = await openFixture();
    const split = await controlState(page, "split");
    const disabledAlpha = await token(page, "--disabled-alpha");
    expect(split.opacity).toBe(1);
    expect(split.color).toBe(
      await resolvedColor(page, `rgb(from var(--text) r g b / ${disabledAlpha})`),
    );
    await page.context().close();
  });

  it("D3: an aria-disabled or busy control ignores keyboard activation, and busy keeps its width", async () => {
    const page = await openFixture();
    for (const id of ["soft-disabled", "busy"]) {
      await page.focus(`#${id}`);
      await page.keyboard.press("Enter");
      await page.keyboard.press("Space");
      expect(await activations(page, id)).toBe(0);
    }

    const busy = await controlState(page, "busy");
    expect(busy).toMatchObject({ opacity: 1, cursor: "progress", layerOpacity: 0 });
    await page.click("#busy", { force: true });
    expect(await activations(page, "busy")).toBe(0);

    await page.evaluate(() => {
      const button = document.getElementById("busy");
      button.removeAttribute("aria-busy");
      button.removeAttribute("aria-disabled");
    });
    expect((await controlState(page, "busy")).width).toBe(busy.width);
    await page.click("#busy");
    expect(await activations(page, "busy")).toBe(1);
    await page.context().close();
  });

  it("D4: layers, outline and press shape animate normally and switch instantly under reduced motion", async () => {
    const durations = async (reducedMotion) => {
      const page = await openFixture({ reducedMotion });
      const result = await page.evaluate(() => {
        const control = document.getElementById("plain");
        const busyParts = document.querySelectorAll("#busy > span");
        return [
          getComputedStyle(control),
          getComputedStyle(control, "::before"),
          getComputedStyle(control, "::after"),
          ...[...busyParts].map((part) => getComputedStyle(part)),
        ].flatMap((style) => style.transitionDuration.split(", ").map(parseFloat));
      });
      await page.context().close();
      return result;
    };

    expect((await durations("no-preference")).every((seconds) => seconds > 0)).toBe(true);
    expect((await durations("reduce")).every((seconds) => seconds === 0)).toBe(true);
  });
});
