import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { embeddedFont, launchUiBrowser } from "./helpers/uiBrowser.js";

const ADDRESS = "https://proxy.example.com";
const ICON = '<span class="material-symbols-outlined">content_copy</span>';
const APP_FONTS = `
  ${embeddedFont("Embedded Mono", "jetbrains-mono/JetBrainsMono-Regular.woff2")}
  ${embeddedFont("Material Symbols Outlined", "../../node_modules/material-symbols/material-symbols-outlined.woff2")}
  :root { --elizabeth-font-mono: "Embedded Mono"; --type-code-family: "Embedded Mono"; }
`;
const MONOSPACE = {
  code: `<code>${ADDRESS}</code>`,
  pre: `<pre>${ADDRESS}</pre>`,
  "a key hint": `<kbd class="ui-kbd">${ADDRESS}</kbd>`,
  "font-mono text": `<span class="font-mono">${ADDRESS}</span>`,
  "text-code text": `<span class="text-code">${ADDRESS}</span>`,
  "a field": `<div class="ui-field-box"><input class="ui-field-slot font-mono" value="${ADDRESS}"></div>`,
  "a multi-line field": `<div class="ui-field-box"><textarea class="ui-field-slot font-mono">${ADDRESS}</textarea></div>`,
};

describe("monospace text in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  let ui;

  beforeAll(async () => {
    ui = await launchUiBrowser();
  });

  afterAll(async () => {
    await ui?.close();
  });

  async function withPage(html, check) {
    const page = await ui.openPage(html, { rootClass: "fonts-loaded", extraCss: APP_FONTS });
    try {
      await page.evaluate(() =>
        Promise.all([
          document.fonts.load('16px "Embedded Mono"'),
          document.fonts.load('24px "Material Symbols Outlined"'),
        ]),
      );
      await check(page);
    } finally {
      await page.context().close();
    }
  }

  it.each(Object.entries(MONOSPACE))("shows an address in %s as typed", async (_place, html) => {
    await withPage(html, async (page) => {
      const text = page.locator("code, pre, kbd, .font-mono, .text-code");
      const drawnWith = async (features) => {
        await text.evaluate((element, value) => {
          element.style.fontFeatureSettings = value;
        }, features);
        return text.screenshot();
      };
      const shown = await text.screenshot();
      expect(shown.equals(await drawnWith('"calt" 0, "liga" 0'))).toBe(true);
      expect(shown.equals(await drawnWith('"calt" 1, "liga" 1'))).toBe(false);
    });
  });

  it("draws an icon inside monospace text as one glyph", async () => {
    await withPage(`<code>${ADDRESS} ${ICON}</code>`, async (page) => {
      const widthInEms = await page
        .locator(".material-symbols-outlined")
        .evaluate(
          (icon) =>
            icon.getBoundingClientRect().width / Number.parseFloat(getComputedStyle(icon).fontSize),
        );
      expect(widthInEms).toBeCloseTo(1);
    });
  });
});
