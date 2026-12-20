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

        const iconSizes = await page.evaluate(() =>
          ["sm-uniform", "md-narrow", "lg-narrow"].map((id) => {
            const btn = document.getElementById(id);
            const glyph = btn.querySelector(".material-symbols-outlined");
            return {
              fontSize: parseFloat(getComputedStyle(glyph).fontSize),
              fits:
                glyph.getBoundingClientRect().width <= btn.getBoundingClientRect().width &&
                glyph.getBoundingClientRect().height <= btn.getBoundingClientRect().height,
            };
          }),
        );
        expect(iconSizes.every((entry) => entry.fits)).toBe(true);
        expect(iconSizes[1].fontSize).toBeGreaterThan(iconSizes[0].fontSize);
        expect(iconSizes[1].fontSize).toBe(iconSizes[2].fontSize);

        const off = await measure("primary-off");
        const on = await measure("primary-on");
        expect(off.glyphs).toEqual(["star"]);
        expect(on.glyphs).toEqual(["star"]);
        expect(off.radius).toBe("16px");
        expect(on.radius).toBe("12px");
        await page.context().close();
      }
    });

    it("keeps Button Loading width and arc placement across every size, mode and density", async () => {
      const sizes = ["sm", "md", "lg"];
      const markup = renderToStaticMarkup(
        h(
          "div",
          { style: { display: "flex", flexDirection: "column", gap: "16px", padding: "32px" } },
          ...sizes.map((size) =>
            h(
              "div",
              { key: size, style: { display: "flex", gap: "16px", alignItems: "center" } },
              h(Button, { id: `primary-idle-${size}`, variant: "primary", size }, "Save changes"),
              h(
                Button,
                { id: `primary-busy-${size}`, variant: "primary", size, loading: true },
                "Save changes",
              ),
              h(
                Button,
                { id: `sec-idle-${size}`, variant: "secondary", size, icon: "save" },
                "Save changes",
              ),
              h(
                Button,
                {
                  id: `sec-busy-${size}`,
                  variant: "secondary",
                  size,
                  icon: "save",
                  loading: true,
                },
                "Save changes",
              ),
              h(Button, { id: `plain-idle-${size}`, variant: "danger", size }, "Reset"),
              h(
                Button,
                { id: `plain-busy-${size}`, variant: "danger", size, loading: true },
                "Reset",
              ),
              h(IconButton, {
                id: `icon-idle-${size}`,
                variant: "secondary",
                size,
                icon: "save",
                label: "Save",
              }),
              h(IconButton, {
                id: `icon-busy-${size}`,
                variant: "secondary",
                size,
                icon: "save",
                label: "Save",
                loading: true,
              }),
            ),
          ),
        ),
      );

      for (const viewportWidth of [375, 1440]) {
        const page = await openMarkup(markup, { viewport: { width: viewportWidth, height: 800 } });
        const measurements = await page.evaluate((sizes) => {
          return sizes.map((size) => {
            const readLabel = (busy, label) => {
              const walker = document.createTreeWalker(busy, NodeFilter.SHOW_TEXT);
              let node;
              while ((node = walker.nextNode())) {
                if (node.textContent.trim() === label) {
                  let minOpacity = 1;
                  for (
                    let el = node.parentElement;
                    el && el !== busy.parentElement;
                    el = el.parentElement
                  ) {
                    minOpacity = Math.min(minOpacity, parseFloat(getComputedStyle(el).opacity));
                  }
                  const range = document.createRange();
                  range.selectNodeContents(node);
                  return { opacity: minOpacity, rect: range.getBoundingClientRect().toJSON() };
                }
              }
              return null;
            };
            const read = (prefix, label) => {
              const idle = document.getElementById(`${prefix}-idle-${size}`);
              const busy = document.getElementById(`${prefix}-busy-${size}`);
              const arc = busy.querySelector(".ui-busy-indicator");
              const content = busy.querySelector(".ui-busy-content");
              return {
                idleW: idle.getBoundingClientRect().width,
                busyW: busy.getBoundingClientRect().width,
                busyOpacity: getComputedStyle(busy).opacity,
                contentOpacity: content ? getComputedStyle(content).opacity : null,
                indicatorOpacity: getComputedStyle(arc).opacity,
                idleRect: idle.getBoundingClientRect().toJSON(),
                busyRect: busy.getBoundingClientRect().toJSON(),
                arcRect: arc.getBoundingClientRect().toJSON(),
                idleLabel: label ? readLabel(idle, label) : null,
                label: label ? readLabel(busy, label) : null,
              };
            };
            const primary = read("primary", "Save changes");
            const chipRect = document
              .getElementById(`primary-busy-${size}`)
              .querySelector(".bg-accent-chip")
              .getBoundingClientRect()
              .toJSON();
            return {
              size,
              primary: { ...primary, chipRect },
              sec: read("sec", "Save changes"),
              plain: read("plain", "Reset"),
              icon: read("icon"),
            };
          });
        }, sizes);

        for (const m of measurements) {
          for (const mode of [m.primary, m.sec, m.plain, m.icon]) {
            expect(mode.busyW).toBe(mode.idleW);
            expect(mode.busyOpacity).toBe("1");
            expect(mode.contentOpacity).toBe("0");
            expect(mode.indicatorOpacity).toBe("1");
          }
          for (const labeled of [m.primary, m.sec, m.plain]) {
            expect(labeled.label).not.toBeNull();
            expect(labeled.label.opacity).toBe(1);
            expect(labeled.arcRect.left).toBeGreaterThanOrEqual(labeled.label.rect.right);
          }
          const plainLeftGap = m.plain.idleLabel.rect.left - m.plain.idleRect.left;
          const plainRightGap = m.plain.idleRect.right - m.plain.idleLabel.rect.right;
          expect(Math.abs(plainLeftGap - plainRightGap)).toBeLessThanOrEqual(1);
          expect(Math.round(m.primary.arcRect.left)).toBe(Math.round(m.primary.chipRect.left));
          expect(Math.round(m.primary.arcRect.width)).toBe(Math.round(m.primary.chipRect.width));
          const iconCenter = m.icon.busyRect.left + m.icon.busyRect.width / 2;
          const iconArcCenter = m.icon.arcRect.left + m.icon.arcRect.width / 2;
          expect(Math.abs(iconArcCenter - iconCenter)).toBeLessThanOrEqual(1);
        }
        await page.context().close();
      }
    });

    it("renders a disabled Outlined-on IconButton toggle with an edge and no fill", async () => {
      const markup = renderToStaticMarkup(
        h(
          "div",
          { style: { display: "flex", gap: "16px", padding: "32px" } },
          h(IconButton, {
            id: "sec-off-disabled",
            variant: "secondary",
            icon: "star",
            label: "Pin",
            pressed: false,
            disabled: true,
          }),
          h(IconButton, {
            id: "sec-on-disabled",
            variant: "secondary",
            icon: "star",
            label: "Pin",
            pressed: true,
            disabled: true,
          }),
        ),
      );
      const page = await openMarkup(markup, { viewport: { width: 1440, height: 800 } });
      const styles = await page.evaluate(() => {
        const read = (id) => {
          const s = getComputedStyle(document.getElementById(id));
          return { bg: s.backgroundColor, border: s.borderTopColor };
        };
        return { off: read("sec-off-disabled"), on: read("sec-on-disabled") };
      });
      expect(styles.on.bg).toBe("rgba(0, 0, 0, 0)");
      expect(styles.on.border).toBe(styles.off.border);
      expect(styles.on.border).not.toBe("rgba(0, 0, 0, 0)");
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
