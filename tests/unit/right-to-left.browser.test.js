import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { bundleHarness, launchUiBrowser } from "./helpers/uiBrowser.js";

const ROOT = path.resolve(import.meta.dirname, "../..");
const HARNESS = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { Icon } from "${ROOT}/src/ui/Icon.tsx";

  const NAMES = [
    "arrow_forward", "arrow_back", "arrow_right", "chevron_left", "chevron_right", "subdirectory_arrow_right",
    "send", "undo", "open_in_new", "expand_more",
  ];
  createRoot(document.getElementById("root")).render(NAMES.map((name) => <Icon key={name} name={name} />));
`;
const TRANSLATE_PAGE = `
  import { initRuntimeI18n } from "${ROOT}/src/i18n/runtime.js";
  Object.defineProperty(document, "cookie", { get: () => "locale=ar" });
  window.fetch = async () => Response.json({ Active: "نشط" });
  window.translated = initRuntimeI18n();
`;
const SENTENCE = (value) => `<p>שלום ${value} עולם</p>`;
const VALUES = {
  code: "<code>/v1/models/</code>",
  kbd: "<kbd>/v1/models/</kbd>",
  "mono text": '<span class="font-mono">/v1/models/</span>',
};

let ui;

beforeAll(async () => {
  ui = await launchUiBrowser({ utilities: "text-start text-end md:text-end md:text-center" });
});

afterAll(async () => {
  await ui?.close();
});

async function openRightToLeft(html) {
  const page = await ui.openPage(html);
  await page.evaluate(() => {
    document.documentElement.dir = "rtl";
  });
  return page;
}

async function openInArabic(html, options) {
  const page = await ui.openPage(html, options);
  await page.addScriptTag({ content: bundleHarness(TRANSLATE_PAGE) });
  await page.evaluate(() => window.translated);
  return page;
}

const characterEdges = (page, selector) =>
  page.locator(selector).evaluate((element) => {
    const text = element.firstChild;
    const edge = (at) => {
      const range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + 1);
      return range.getBoundingClientRect().left;
    };
    return { first: edge(0), last: edge(text.length - 1) };
  });

describe("a right-to-left page in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each(Object.entries(VALUES))(
    "%s keeps its order and its place in a sentence",
    async (_, value) => {
      const page = await openRightToLeft(SENTENCE(value));
      const { first, last } = await characterEdges(page, "p > *");
      expect(first).toBeLessThan(last);

      const { before, own, after } = await page.locator("p").evaluate((sentence) => {
        const left = (node) => {
          const range = document.createRange();
          range.selectNodeContents(node);
          return range.getBoundingClientRect().left;
        };
        const [start, element, end] = sentence.childNodes;
        return { before: left(start), own: left(element), after: left(end) };
      });
      expect(before).toBeGreaterThan(own);
      expect(own).toBeGreaterThan(after);
    },
  );

  it("starts code blocks at the left and mono values at the right", async () => {
    const page = await openRightToLeft(
      '<pre class="text-code">/v1/models/</pre><div class="font-mono">/v1/models/</div>',
    );
    const middle = await page.evaluate(() => innerWidth / 2);
    const block = await characterEdges(page, "pre");
    const value = await characterEdges(page, "div");
    expect(block.first).toBeLessThan(block.last);
    expect(block.last).toBeLessThan(middle);
    expect(value.first).toBeLessThan(value.last);
    expect(value.first).toBeGreaterThan(middle);
  });

  it.each(["", "ui-field-box", "ui-field-slot"])(
    "starts multi-line mono fields at the left and one-line ones at the right (%s)",
    async (fieldClass) => {
      const page = await openRightToLeft(
        `<div class="ui-field-box">
          <textarea class="${fieldClass} font-mono"></textarea>
          <input class="${fieldClass} font-mono" />
          <textarea class="${fieldClass}" dir="ltr" id="own-direction"></textarea>
        </div>`,
      );
      const alignment = (selector) =>
        page.locator(selector).evaluate((field) => {
          const { direction, textAlign } = getComputedStyle(field);
          return { direction, textAlign };
        });
      expect(await alignment("textarea.font-mono")).toEqual({
        direction: "ltr",
        textAlign: "start",
      });
      expect(await alignment("input")).toEqual({ direction: "ltr", textAlign: "right" });
      expect(await alignment("#own-direction")).toEqual({ direction: "ltr", textAlign: "start" });
    },
  );

  it("reads an untranslated sentence from the left, aligned to the right", async () => {
    const page = await openInArabic('<p style="width: 400px"><b>8</b> accounts counted.</p>');
    const edges = await page.locator("p").evaluate((sentence) => {
      const box = (node) => {
        const range = document.createRange();
        range.selectNodeContents(node);
        return range.getBoundingClientRect();
      };
      const words = sentence.lastChild;
      const stop = document.createRange();
      stop.setStart(words, words.data.indexOf("."));
      stop.setEnd(words, words.data.indexOf(".") + 1);
      return {
        number: box(sentence.firstChild).left,
        words: box(words).left,
        stop: stop.getBoundingClientRect().right,
        end: sentence.getBoundingClientRect().right,
      };
    });
    expect(edges.number).toBeLessThan(edges.words);
    expect(edges.words).toBeLessThan(edges.stop);
    expect(edges.stop).toBeCloseTo(edges.end, 0);
  });

  it.each([
    "<p><b>Active</b> · <i>8</i> accounts counted<u>.</u></p>",
    "<p><b>Active</b> · <i>8</i> accounts use <u data-i18n-skip>my key</u></p>",
    "<p><b>Active</b> · <i data-i18n-skip>my key</i> is used<u>.</u></p>",
  ])("reads the untranslated pieces beside a translated word as one sentence: %s", async (html) => {
    const page = await openInArabic(html);
    const { active, number, words, stop } = await page.locator("p").evaluate((sentence) => {
      const left = (selector) => sentence.querySelector(selector).getBoundingClientRect().left;
      const words = document.createRange();
      words.selectNodeContents(sentence.querySelector("i").nextSibling);
      return {
        active: left("b"),
        number: left("i"),
        words: words.getBoundingClientRect().left,
        stop: left("u"),
      };
    });
    expect(number).toBeLessThan(words);
    expect(words).toBeLessThan(stop);
    expect(stop).toBeLessThan(active);
  });

  it("moves untranslated text to the side its classes choose at each width", async () => {
    const page = await openInArabic(
      '<p id="end" class="md:text-end">Two words.</p>' +
        '<p id="center" class="text-start md:text-center">Two words.</p>' +
        '<table class="w-full text-start"><tr><th>Two words.</th><td class="text-end">Two words.</td></tr></table>' +
        '<button id="plain" class="w-full">Two words.</button>' +
        '<span class="ui-field-box"><button class="ui-field-slot">Two words.</button></span>' +
        '<button class="ui-list-row block">Two words.</button>',
      { contextOptions: { viewport: { width: 375, height: 700 } } },
    );
    const side = (selector) =>
      page.locator(selector).evaluate((element) => {
        const box = element.getBoundingClientRect();
        const range = document.createRange();
        range.selectNodeContents(element);
        const text = range.getBoundingClientRect();
        const offCentre = text.left - box.left - (box.right - text.right);
        if (Math.abs(offCentre) < 2) return "center";
        return offCentre > 0 ? "right" : "left";
      });
    expect(await side("#end")).toBe("right");
    expect(await side("#center")).toBe("right");
    expect(await side("th")).toBe("right");
    expect(await side("td")).toBe("left");
    expect(await side("#plain")).toBe("center");
    expect(await side(".ui-field-slot")).toBe("right");
    expect(await side(".ui-list-row")).toBe("right");

    await page.setViewportSize({ width: 1440, height: 700 });
    expect(await side("#end")).toBe("left");
    expect(await side("#center")).toBe("center");
  });

  it("orders placeholders by their own language, on the side of their field", async () => {
    const page = await openRightToLeft(
      '<input placeholder="Paste it here..." />' +
        '<input class="font-mono" placeholder="Paste it here..." />' +
        '<textarea placeholder="Paste it here..."></textarea>' +
        '<textarea class="font-mono" placeholder="Paste it here..."></textarea>' +
        '<textarea dir="ltr" placeholder="Paste it here..."></textarea>',
    );
    const placeholders = await page.locator("input, textarea").evaluateAll((fields) =>
      fields.map((field) => {
        const { unicodeBidi, textAlign } = getComputedStyle(field, "::placeholder");
        return { unicodeBidi, textAlign };
      }),
    );
    expect(placeholders).toEqual(
      ["right", "right", "right", "left", "left"].map((textAlign) => ({
        unicodeBidi: "plaintext",
        textAlign,
      })),
    );
  });

  it("mirrors only the icons that point along the reading direction", async () => {
    const page = await openRightToLeft('<div id="root"></div>');
    await page.addScriptTag({ content: bundleHarness(HARNESS) });
    const mirrored = () =>
      page
        .locator("#root > span")
        .evaluateAll((icons) =>
          icons
            .filter((icon) => getComputedStyle(icon).scale === "-1 1")
            .map((icon) => icon.textContent),
        );
    await page.locator("#root > span").first().waitFor({ state: "attached" });
    expect(await mirrored()).toEqual([
      "arrow_forward",
      "arrow_back",
      "arrow_right",
      "chevron_left",
      "chevron_right",
      "subdirectory_arrow_right",
    ]);

    await page.evaluate(() => {
      document.documentElement.dir = "ltr";
    });
    expect(await mirrored()).toEqual([]);
  });
});
