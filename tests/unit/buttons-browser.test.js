import fs from "node:fs";
import path from "node:path";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { chromium } from "playwright-core";
import { compile } from "tailwindcss";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";

const ROOT = path.resolve(import.meta.dirname, "../..");
const h = React.createElement;
const { Button, IconButton } = await import("@/ui/Button");
const { CodeBlock } = await import("@/ui/CodeBlock");
const { CopyButton } = await import("@/ui/CopyButton");

async function buildCss(html) {
  const tw = fs.readFileSync(path.join(ROOT, "node_modules/tailwindcss/index.css"), "utf8");
  const elizabeth = fs.readFileSync(path.join(ROOT, "src/app/elizabeth.css"), "utf8");
  const states = fs.readFileSync(path.join(ROOT, "src/ui/states.css"), "utf8");
  const compiler = await compile(`${tw}\n${elizabeth}\n${states}`);
  const classes = new Set();
  for (const m of html.matchAll(/class="([^"]+)"/g)) {
    for (const token of m[1].split(/\s+/)) if (token) classes.add(token);
  }
  return compiler.build([...classes]);
}

let browser;

beforeAll(async () => {
  browser = await chromium.launch();
});

afterAll(async () => {
  await browser?.close();
});

async function openMarkup(markup, options = {}) {
  const css = await buildCss(markup);
  const context = await browser.newContext({
    viewport: options.viewport ?? { width: 375, height: 812 },
    reducedMotion: options.reducedMotion ?? "no-preference",
  });
  const page = await context.newPage();
  const iconStub =
    ".material-symbols-outlined{display:inline-block;width:1em;height:1em;overflow:hidden}";
  await page.setContent(`<!doctype html><style>${css}\n${iconStub}</style><body>${markup}</body>`);
  return page;
}

describe(
  "Button and IconButton geometry and computed styles in Chromium",
  { tags: ["kind/ui", "feature/ui"] },
  () => {
    it("renders catalogue heights, rest colours and press-shape radii at touch and dense density", async () => {
      const markup = renderToStaticMarkup(
        h(
          "div",
          { style: { display: "flex", gap: "16px", padding: "32px", alignItems: "center" } },
          h(Button, { id: "xs", variant: "primary", size: "sm" }, "XS"),
          h(Button, { id: "s-sq", variant: "tonal", size: "md", shape: "square" }, "S"),
          h(Button, { id: "m", variant: "dangerTonal", size: "lg" }, "M"),
          h(Button, { id: "m-sq", variant: "secondary", size: "lg", shape: "square" }, "MSq"),
        ),
      );

      for (const [width, expectedFont] of [
        [375, { xs: "14px", m: "16px" }],
        [1440, { xs: "13px", m: "13px" }],
      ]) {
        const page = await openMarkup(markup, {
          viewport: { width, height: 800 },
          reducedMotion: "reduce",
        });
        const read = (id) =>
          page.evaluate((id) => {
            const el = document.getElementById(id);
            const s = getComputedStyle(el);
            return {
              height: Math.round(el.getBoundingClientRect().height),
              fontSize: s.fontSize,
              radius: s.borderTopLeftRadius,
              bg: s.backgroundColor,
            };
          }, id);

        const xs = await read("xs");
        const sSq = await read("s-sq");
        const m = await read("m");
        const mSq = await read("m-sq");
        expect(xs).toMatchObject({ height: 32, fontSize: expectedFont.xs, radius: "16px" });
        expect(sSq).toMatchObject({ height: 40, radius: "12px" });
        expect(m).toMatchObject({ height: 56, fontSize: expectedFont.m, radius: "28px" });
        expect(mSq).toMatchObject({ height: 56, radius: "16px" });

        await page.evaluate(() => {
          for (const id of ["xs", "s-sq", "m", "m-sq"]) {
            document.getElementById(id).setAttribute("data-pressed", "");
          }
        });
        expect((await read("xs")).radius).toBe("12px");
        expect((await read("s-sq")).radius).toBe("8px");
        expect((await read("m")).radius).toBe("16px");
        expect((await read("m-sq")).radius).toBe("12px");
        await page.context().close();
      }
    });

    it("keeps IconButton touch targets at every width and toggles corners without a primary chip", async () => {
      const markup = renderToStaticMarkup(
        h(
          "div",
          { style: { display: "flex", gap: "24px", padding: "32px", alignItems: "center" } },
          h(IconButton, {
            id: "sm-narrow",
            icon: "close",
            label: "Close",
            size: "sm",
            width: "narrow",
          }),
          h(IconButton, {
            id: "sm-uniform",
            icon: "edit",
            label: "Edit",
            size: "sm",
            width: "uniform",
          }),
          h(IconButton, {
            id: "sm-wide",
            icon: "tune",
            label: "Filter",
            size: "sm",
            width: "wide",
          }),
          h(IconButton, {
            id: "md-narrow",
            icon: "close",
            label: "Close",
            size: "md",
            width: "narrow",
          }),
          h(IconButton, {
            id: "md-wide",
            icon: "tune",
            label: "Filter",
            size: "md",
            width: "wide",
          }),
          h(IconButton, {
            id: "lg-narrow",
            icon: "close",
            label: "Close",
            size: "lg",
            width: "narrow",
          }),
          h(IconButton, {
            id: "primary-off",
            icon: "star",
            label: "Pin",
            variant: "primary",
            pressed: false,
          }),
          h(IconButton, {
            id: "primary-on",
            icon: "star",
            label: "Pin",
            variant: "primary",
            pressed: true,
          }),
        ),
      );

      for (const [viewportWidth, minTarget] of [
        [375, 48],
        [1440, 32],
      ]) {
        const page = await openMarkup(markup, { viewport: { width: viewportWidth, height: 800 } });
        const measure = (id) =>
          page.evaluate((id) => {
            const btn = document.getElementById(id);
            const hit = btn.firstElementChild;
            const bRect = btn.getBoundingClientRect();
            const hRect = hit.getBoundingClientRect();
            return {
              btnW: Math.round(bRect.width),
              btnH: Math.round(bRect.height),
              hitW: Math.round(hRect.width),
              hitH: Math.round(hRect.height),
              radius: getComputedStyle(btn).borderTopLeftRadius,
              glyphs: [...btn.querySelectorAll(".material-symbols-outlined")].map(
                (g) => g.textContent,
              ),
            };
          }, id);

        const expectedWidths = {
          "sm-narrow": 28,
          "sm-uniform": 32,
          "sm-wide": 40,
          "md-narrow": 32,
          "md-wide": 52,
          "lg-narrow": 48,
        };
        for (const [id, expectedW] of Object.entries(expectedWidths)) {
          const m = await measure(id);
          expect(m.btnW).toBe(expectedW);
          expect(m.hitW).toBeGreaterThanOrEqual(minTarget);
          expect(m.hitH).toBeGreaterThanOrEqual(minTarget);
        }

        const off = await measure("primary-off");
        const on = await measure("primary-on");
        expect(off.glyphs).toEqual(["star"]);
        expect(on.glyphs).toEqual(["star"]);
        expect(off.radius).toBe("16px");
        expect(on.radius).toBe("12px");
        await page.context().close();
      }
    });

    it("keeps exact Button width when switching between idle and busy states", async () => {
      const markup = renderToStaticMarkup(
        h(
          "div",
          { style: { display: "flex", gap: "16px", padding: "32px" } },
          h(Button, { id: "idle", variant: "primary", size: "md" }, "Save changes"),
          h(Button, { id: "busy", variant: "primary", size: "md", loading: true }, "Save changes"),
        ),
      );
      const page = await openMarkup(markup, { viewport: { width: 1440, height: 800 } });
      const rects = await page.evaluate(() => {
        const idle = document.getElementById("idle");
        const busy = document.getElementById("busy");
        return {
          idleW: idle.getBoundingClientRect().width,
          busyW: busy.getBoundingClientRect().width,
          busyContentOpacity: getComputedStyle(busy.querySelector(".ui-busy-content")).opacity,
          busyIndicatorOpacity: getComputedStyle(busy.querySelector(".ui-busy-indicator")).opacity,
        };
      });
      expect(rects.busyW).toBe(rects.idleW);
      expect(rects.busyContentOpacity).toBe("0");
      expect(rects.busyIndicatorOpacity).toBe("1");
      await page.context().close();
    });

    it("switches press shape and CopyButton crossfades instantly under reduced motion and avoids 375px overflow", async () => {
      const markup = renderToStaticMarkup(
        h(
          "div",
          { style: { width: "375px", padding: "12px", boxSizing: "border-box" } },
          h(Button, { id: "btn", variant: "primary" }, "Save"),
          h(
            "div",
            { className: "flex items-center justify-between gap-2" },
            h("span", null, "Console log"),
            h(CopyButton, { value: "abc", label: "Copy logs" }),
          ),
          h(CodeBlock, { title: "Config", copy: "abc", text: "key=value" }),
        ),
      );
      const page = await openMarkup(markup, {
        viewport: { width: 375, height: 812 },
        reducedMotion: "reduce",
      });
      const result = await page.evaluate(() => {
        const btn = document.getElementById("btn");
        const copyIcons = document.querySelectorAll(
          'button[aria-label="Copy logs"] .material-symbols-outlined',
        );
        const codeCopy = document.querySelector('button[aria-label="Copy"]');
        return {
          btnTransition: getComputedStyle(btn).transitionDuration,
          iconTransitions: [...copyIcons].map((el) => {
            const s = getComputedStyle(el);
            return s.transitionProperty === "none" || s.transitionDuration === "0s";
          }),
          codeCopyHeight: Math.round(codeCopy.getBoundingClientRect().height),
          overflow: document.documentElement.scrollWidth > document.documentElement.clientWidth,
        };
      });
      expect(result.btnTransition).toBe("0s");
      expect(result.iconTransitions.every(Boolean)).toBe(true);
      expect(result.codeCopyHeight).toBe(40);
      expect(result.overflow).toBe(false);
      await page.context().close();
    });
  },
);
