import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import {
  bundleHarness,
  finishMotions,
  ICON_FOOTPRINT_CSS,
  launchUiBrowser,
} from "./helpers/uiBrowser.js";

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
const SHARED_COMPONENTS = `
  import React, { useState } from "react";
  import { createRoot } from "react-dom/client";
  import { Input } from "${ROOT}/src/ui/Field.tsx";
  import { ListRow } from "${ROOT}/src/ui/ListRow.tsx";
  import { Segmented } from "${ROOT}/src/ui/Segmented.tsx";

  const PERIODS = ["Day", "Last seven days", "Month", "Quarter", "Everything so far"];
  function Page() {
    const [period, setPeriod] = useState("Day");
    return (
      <div style={{ width: 300 }}>
        <ListRow
          title={<span className="font-mono">{"a-long-combo-name-".repeat(5)}</span>}
          subtitle={<span className="font-mono">{"a-provider/a-long-model-name-".repeat(5)}</span>}
        />
        <ListRow title={<>نشط <span className="font-mono">gpt-5</span></>} />
        <ListRow title={<>Uses <span className="font-mono">{"a-long-model-name-".repeat(5)}</span></>} />
        <Input aria-label="Price" type="number" defaultValue="3" className="text-end" />
        <Input aria-label="Name" defaultValue="Two words" />
        <Segmented
          label="Period"
          value={period}
          onChange={setPeriod}
          options={PERIODS.map((label) => ({ value: label, label }))}
        />
      </div>
    );
  }
  createRoot(document.getElementById("root")).render(<Page />);
`;
const STATS = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { InlineStat } from "${ROOT}/src/ui/Stat.tsx";

  createRoot(document.getElementById("root")).render(
    ["live", "Active"].map((label) => <InlineStat key={label} value="12 / 40" label={label} />),
  );
`;
const VALUE_FIELDS = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { CopyButton } from "${ROOT}/src/ui/CopyButton.tsx";
  import { ValueField } from "${ROOT}/src/ui/ValueField.tsx";

  const LONG = "https://demo.example/".repeat(10);
  createRoot(document.getElementById("root")).render(
    <div style={{ width: 300 }}>
      <ValueField>{LONG}</ValueField>
      <ValueField buttons={<CopyButton value={LONG} size="xs" />}>{LONG}</ValueField>
      <ValueField>short</ValueField>
    </div>,
  );
`;
const CUSTOMER_USAGE = {
  key: { name: "Demo customer" },
  period: {
    period: "month",
    resetsAt: "2027-01-01T00:00:00Z",
    spend: 12.4,
    tokens: 0,
    requests: 1,
  },
  budget: { enabled: true, spendLimit: 20, tokenLimit: null, requestLimit: null, ratio: 0.62 },
  daily: [],
  byModel: [],
  recent: [],
};
const CUSTOMER_VIEW = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { CustomerView } from "${ROOT}/src/ui/customer/CustomerView.tsx";

  const storage = { getItem: () => null, setItem() {}, removeItem() {} };
  Object.defineProperty(window, "localStorage", { value: storage });
  Object.defineProperty(window, "sessionStorage", { value: { ...storage, getItem: () => "demo" } });
  window.fetch = async () => Response.json(${JSON.stringify(CUSTOMER_USAGE)});
  createRoot(document.getElementById("root")).render(<CustomerView />);
`;
const TRANSLATE_PAGE = `
  import { initRuntimeI18n, reloadTranslations } from "${ROOT}/src/i18n/runtime.js";
  let locale = "ar";
  Object.defineProperty(document, "cookie", { get: () => "locale=" + locale });
  window.fetch = async () => {
    document.body.getBoundingClientRect();
    return Response.json({ Active: "نشط" });
  };
  window.switchLocale = (chosen) => {
    locale = chosen;
    return reloadTranslations();
  };
  window.translated = initRuntimeI18n();
`;
const DASHBOARD = `${ROOT}/src/app/(dashboard)/dashboard`;
const pageHarness = (component, file, answer) => `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { FrameSlotsProvider } from "${ROOT}/src/ui/frame/slots.tsx";
  import { ${component} } from "${DASHBOARD}/${file}";

  const answer = ${JSON.stringify(answer)};
  window.fetch = async () => Response.json(answer);
  window.EventSource = class { close() {} };
  createRoot(document.getElementById("root")).render(
    <FrameSlotsProvider><${component} /></FrameSlotsProvider>,
  );
`;
const RUNNING_TEXT_FIELDS = {
  "Playground message": pageHarness("ChatWorkbench", "basic-chat/workbench/ChatWorkbench.tsx", {
    connections: [{ id: "demo", provider: "openai-compatible-demo" }],
    models: [{ id: "demo-model", name: "Demo Model" }],
    keys: [],
  }),
  "custom system prompt": pageHarness("TokenSaver", "token-saver/TokenSaver.tsx", {
    customPromptEnabled: true,
  }),
};
const MESSAGES = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { MessageBody } from "${DASHBOARD}/basic-chat/workbench/MessageBody.tsx";

  createRoot(document.getElementById("root")).render(
    <>
      <MessageBody text="An English text." />
      <MessageBody text="نص عربي" />
    </>,
  );
`;
const LIVE_TRAFFIC = pageHarness("LiveTraffic", "usage/live/LiveTraffic.tsx", {
  details: ["demo", "next"].map((id) => ({
    id,
    model: "demo-model",
    provider: "openai",
    status: "ok",
    timestamp: "2026-01-01T12:00:00.000Z",
    tokens: { prompt_tokens: 1200, completion_tokens: 300 },
  })),
});
const PROXY_MENU = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import ConnectionRow from "${DASHBOARD}/providers/[id]/ConnectionRow.js";

  createRoot(document.getElementById("root")).render(
    <ConnectionRow connection={{ name: "Demo account" }} proxyPools={[{ id: "demo", name: "Demo pool" }]} />,
  );
`;
const CUSTOM_ENDPOINT = `
  import React from "react";
  import { createRoot } from "react-dom/client";
  import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
  import { MediaDetail } from "${DASHBOARD}/media-providers/workbench/MediaDetail.tsx";
  import { kindById } from "${DASHBOARD}/media-providers/workbench/model.ts";

  window.fetch = () => new Promise(() => {});
  window.EventSource = class extends EventTarget { close() {} };
  const endpoint = {
    id: "demo-endpoint",
    name: "Demo endpoint",
    custom: { id: "demo-endpoint", prefix: "acme" },
    connections: [],
    stats: { total: 0 },
    status: "none",
  };
  createRoot(document.getElementById("root")).render(
    <AppRouterContext.Provider value={{ push() {}, replace() {} }}>
      <MediaDetail p={endpoint} kind={kindById("embedding")} />
    </AppRouterContext.Provider>,
  );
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

const asShown = (page, selector) =>
  page.locator(selector).evaluate((label) => {
    const text = label.firstChild;
    const left = (at) => {
      const range = document.createRange();
      range.setStart(text, at);
      range.setEnd(text, at + 1);
      return range.getBoundingClientRect().left;
    };
    return [...text.data]
      .map((character, at) => ({ character, left: left(at) }))
      .sort((one, other) => one.left - other.left)
      .map(({ character }) => character)
      .join("");
  });

const gapsTo = (sibling, locator) =>
  locator.evaluate((element, siblingName) => {
    const box = (node) => {
      const range = document.createRange();
      range.selectNodeContents(node);
      return range.getBoundingClientRect();
    };
    const own = box(element);
    const other = box(element[siblingName]);
    return { onTheLeft: own.left - other.right, onTheRight: other.left - own.right };
  }, sibling);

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

  it("orders a label that ends in signs on first load and after each language switch", async () => {
    const page = await openInArabic("<button>Markup (%)</button>");
    expect(await asShown(page, "button")).toBe("Markup (%)");
    for (const locale of ["en", "ar"]) {
      await page.evaluate((chosen) => window.switchLocale(chosen), locale);
      expect(await page.evaluate(() => document.documentElement.lang)).toBe(locale);
      expect(await asShown(page, "button")).toBe("Markup (%)");
    }
  });

  it.each(['<div id="label">Warn at (%)</div>', '<div><b id="label">Warn at (%)</b></div>'])(
    "orders a label laid out before it is known to be untranslated, and keeps its selection: %s",
    async (label) => {
      const page = await openInArabic("<main>Some words</main>");
      await page.locator("main").evaluate((main, html) => {
        main.insertAdjacentHTML("beforeend", html);
        const text = main.querySelector("#label").firstChild;
        getSelection().setBaseAndExtent(text, 5, text, 7);
        main.getBoundingClientRect();
      }, label);
      expect(await asShown(page, "#label")).toBe("Warn at (%)");
      expect(await page.evaluate(() => getSelection().toString())).toBe("at");
    },
  );

  it("orders a label whose translated text becomes untranslated", async () => {
    const page = await openInArabic("<main>Some words<p>Active</p></main>");
    expect(await page.locator("p").textContent()).toBe("نشط");
    await page.locator("p").evaluate((label) => {
      label.firstChild.nodeValue = "Markup (%)";
      label.getBoundingClientRect();
    });
    expect(await asShown(page, "p")).toBe("Markup (%)");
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

  it("reads a menu path from the right, also between two untranslated words", async () => {
    const page = await openInArabic(
      "<p><b>Active</b> → <b>Applications</b> → <b>Tokens</b> → <b>Create a token</b></p>",
    );
    const steps = await page
      .locator("b")
      .evaluateAll((all) => all.map((step) => step.getBoundingClientRect().left));
    expect(steps).toEqual(steps.toSorted((one, other) => other - one));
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

  describe("shared components", () => {
    const openComponents = async () => {
      const page = await ui.openPage('<div id="root"></div>', {
        contextOptions: { reducedMotion: "reduce" },
      });
      await page.evaluate(() => document.documentElement.setAttribute("dir", "rtl"));
      await page.addScriptTag({ content: bundleHarness(SHARED_COMPONENTS) });
      await page.waitForSelector(".ui-segment-tab");
      return page;
    };

    it.each([
      ["title", 1],
      ["subtitle", 2],
    ])("show the beginning of a list %s that is cut", async (_, position) => {
      const page = await openComponents();
      const line = await page.locator(`:nth-match(.ui-cut-line, ${position})`).boundingBox();
      const value = `:nth-match(.ui-cut-line > .font-mono, ${position})`;
      const { first, last } = await characterEdges(page, value);
      expect(first).toBeCloseTo(line.x, 0);
      expect(last).toBeGreaterThan(line.x + line.width);
    });

    it("start a list title with its Arabic words, before the value beside them", async () => {
      const page = await openComponents();
      const title = page.locator(".ui-cut-line", { hasText: "نشط" });
      const words = await gapsTo("previousSibling", title.locator(".font-mono"));
      expect(words.onTheRight).toBeCloseTo(0, 0);
    });

    it("show the beginning of a cut value after the English words before it", async () => {
      const page = await openComponents();
      const title = page.locator(".ui-cut-line", { hasText: "Uses" });
      const line = await title.boundingBox();
      const value = title.locator(".font-mono");
      const words = await gapsTo("previousSibling", value);
      const { left } = await value.evaluate((element) => element.getClientRects()[0].toJSON());
      expect(words.onTheLeft).toBeCloseTo(0, 0);
      expect(left).toBeGreaterThan(line.x);
      expect(left).toBeLessThan(line.x + line.width / 2);
    });

    it("align a price at the end of its field and a name at the start, in both directions", async () => {
      const page = await openComponents();
      const alignment = (name) =>
        page.getByLabel(name).evaluate((field) => getComputedStyle(field).textAlign);
      expect(await alignment("Price")).toBe("left");
      expect(await alignment("Name")).toBe("right");
      await page.evaluate(() => document.documentElement.setAttribute("dir", "ltr"));
      expect(await alignment("Price")).toBe("end");
      expect(await alignment("Name")).toBe("start");
    });

    it("keep a value to copy off its box's edges and its buttons", async () => {
      const page = await openRightToLeft('<div id="root"></div>');
      await page.addStyleTag({ content: ICON_FOOTPRINT_CSS });
      await page.addScriptTag({ content: bundleHarness(VALUE_FIELDS) });
      await page.locator("code").first().waitFor();
      const [cut, cutBesideButtons, short] = await page.locator("code").evaluateAll((values) =>
        values.map((value) => {
          const text = document.createRange();
          text.selectNodeContents(value);
          const { left, right } = text.getBoundingClientRect();
          const box = value.parentElement.getBoundingClientRect();
          const buttons = value.nextElementSibling?.querySelector("button");
          return {
            before: box.right - right,
            after: left - (buttons?.getBoundingClientRect().right ?? box.left),
          };
        }),
      );
      expect(cut.after).toBeCloseTo(12, 0);
      expect(cutBesideButtons.after).toBeCloseTo(12, 0);
      expect(short.before).toBeCloseTo(12, 0);
    });

    const openTranslated = async (harness) => {
      const page = await ui.openPage('<div id="root"></div>');
      await page.addScriptTag({ content: bundleHarness(harness) });
      await page.getByText("12").first().waitFor();
      await page.addScriptTag({ content: bundleHarness(TRANSLATE_PAGE) });
      await page.evaluate(() => window.translated);
      return page;
    };

    it("read a stat from the left until its label is translated", async () => {
      const values = (await openTranslated(STATS)).locator("#root b");
      const label = await gapsTo("nextSibling", values.nth(0));
      const translatedLabel = await gapsTo("nextSibling", values.nth(1));
      expect(label.onTheRight).toBeCloseTo(6, 0);
      expect(translatedLabel.onTheLeft).toBeCloseTo(6, 0);
    });

    it("read the customer's budget from the left", async () => {
      const page = await openTranslated(CUSTOMER_VIEW);
      const limit = page.getByText("of $20.00", { exact: true });
      const spend = await gapsTo("previousSibling", limit);
      expect(spend.onTheLeft).toBeCloseTo(12, 0);
    });

    it("keep the tab on the chosen segment, also once the page turns around", async () => {
      const page = await openComponents();
      const expectTabOnChosen = async () => {
        const tab = await page.locator(".ui-segment-tab").boundingBox();
        const chosen = await page.locator('[aria-checked="true"]').boundingBox();
        expect(Math.abs(tab.x - chosen.x)).toBeLessThan(2);
        expect(Math.abs(tab.width - chosen.width)).toBeLessThan(2);
      };
      await expectTabOnChosen();
      await page.getByRole("radio", { name: "Everything so far" }).click();
      await expectTabOnChosen();
      await page.evaluate(() => document.documentElement.setAttribute("dir", "ltr"));
      await expectTabOnChosen();
    });
  });

  it.each([
    ["https://", "ltr"],
    ["Team (prod)", "ltr"],
    ["فريق (prod)", "rtl"],
  ])("shows %s in a one-line field in its own order, at the right", async (value, ownDirection) => {
    const field = `<input value="${value}" />`;
    const alignedRight = `<input value="${value}" dir="${ownDirection}" style="text-align: right" />`;
    const page = await openRightToLeft(`<div dir="ltr">${field}</div>`);
    const reference = await ui.openPage(alignedRight);
    const pixels = (somePage) => somePage.locator("input").screenshot();
    expect((await pixels(page)).equals(await pixels(reference))).toBe(true);
  });

  it.each(Object.entries(RUNNING_TEXT_FIELDS))(
    "aligns the %s by its own language",
    async (_, harness) => {
      const page = await openInArabic('<div id="root"></div>');
      await page.addScriptTag({ content: bundleHarness(harness) });
      const field = page.locator("textarea");
      for (const text of ["", "An English text.", "نص عربي"]) {
        await field.fill(text);
        await page.evaluate(
          () => new Promise((drawn) => requestAnimationFrame(() => requestAnimationFrame(drawn))),
        );
        const alignment = await field.evaluate((element) => {
          const { direction, unicodeBidi, textAlign } = getComputedStyle(element);
          return { direction, unicodeBidi, textAlign };
        });
        expect(alignment).toEqual({
          direction: "rtl",
          unicodeBidi: "plaintext",
          textAlign: "start",
        });
      }
    },
  );

  it("aligns each paragraph of a message by its own language", async () => {
    const page = await openInArabic('<div id="root"></div>');
    await page.addScriptTag({ content: bundleHarness(MESSAGES) });
    const middle = await page.evaluate(() => innerWidth / 2);
    const english = await characterEdges(page, "#root > :first-child p");
    const arabic = await characterEdges(page, "#root > :last-child p");
    expect(english.last).toBeLessThan(middle);
    expect(arabic.last).toBeGreaterThan(middle);
  });

  async function openRequestDetails(direction, width) {
    const page = await ui.openPage('<div id="root"></div>', {
      contextOptions: { viewport: { width, height: 900 }, reducedMotion: "reduce" },
      extraCss: ICON_FOOTPRINT_CSS,
    });
    await page.evaluate((dir) => {
      document.documentElement.dir = dir;
    }, direction);
    await page.addScriptTag({ content: bundleHarness(LIVE_TRAFFIC) });
    await page.locator("button[data-req]").first().click();
    await page.getByRole("dialog").waitFor();
    await finishMotions(page);
    return page;
  }

  it.each([
    ["ltr", 768],
    ["ltr", 1023],
    ["rtl", 768],
    ["rtl", 1023],
  ])(
    "lets the end of each %s feed row scroll out from under the request details at %ipx",
    async (direction, width) => {
      const page = await openRequestDetails(direction, width);
      const table = page.locator("button[data-req]").first().locator("xpath=../..");
      const sideways = () => table.evaluate((element) => element.scrollLeft);
      expect(await sideways()).toBe(0);

      await table.evaluate(
        (element, toEnd) => {
          element.scrollLeft = toEnd * element.scrollWidth;
        },
        direction === "ltr" ? 1 : -1,
      );
      const gaps = await page.evaluate(() => {
        const details = document.querySelector("[role=dialog]").getBoundingClientRect();
        return [...document.querySelectorAll("button[data-req]")].map((row) => {
          const { left, right } = row.getBoundingClientRect();
          return Math.max(details.left - right, left - details.right);
        });
      });
      expect(gaps).toHaveLength(2);
      for (const gap of gaps) expect(gap).toBeGreaterThan(0);

      const atEnd = await sideways();
      expect(atEnd).not.toBe(0);
      await page.keyboard.press("j");
      await page.locator("button[data-req]").nth(1).and(page.locator("[aria-current]")).waitFor();
      expect(await sideways()).toBe(atEnd);
    },
  );

  it("leaves the live feed the same room beside the request details as from left to right", async () => {
    const roomBesideDetails = async (direction) => {
      const page = await openRequestDetails(direction, 1440);
      return page.evaluate(() => {
        const box = (element) => element.getBoundingClientRect();
        const details = box(document.querySelector("[role=dialog]"));
        const feed = box(
          document.querySelector("button[data-req]").closest(".md\\:overflow-x-auto"),
        );
        const gap = Math.max(details.left - feed.right, feed.left - details.right);
        return { gap: Math.round(gap), width: Math.round(feed.width) };
      });
    };
    const leftToRight = await roomBesideDetails("ltr");
    expect(leftToRight.gap).toBeGreaterThan(0);
    expect(await roomBesideDetails("rtl")).toEqual(leftToRight);
  });

  it("opens an account's proxy menu from the left edge of its button", async () => {
    const page = await ui.openPage('<div id="root"></div>', { extraCss: ICON_FOOTPRINT_CSS });
    await page.evaluate(() => {
      document.documentElement.dir = "rtl";
    });
    await page.addScriptTag({ content: bundleHarness(PROXY_MENU) });
    const button = page.getByRole("button", { name: "Proxy", exact: true });
    await button.click();
    const menu = page.locator("body > div", { has: page.getByText("Demo pool") });
    const buttonBox = await button.boundingBox();
    const menuBox = await menu.boundingBox();
    expect(menuBox.x).toBeCloseTo(buttonBox.x, 0);
    expect(menuBox.width).toBeGreaterThan(buttonBox.width);
  });

  it("keeps the dot of a custom endpoint's tag between its two words", async () => {
    const page = await openRightToLeft('<div id="root"></div>');
    await page.addScriptTag({ content: bundleHarness(CUSTOM_ENDPOINT) });
    const fromTheLeft = await page.locator(".cf-tag", { hasText: "acme" }).evaluate((tag) => {
      const texts = document.createTreeWalker(tag, NodeFilter.SHOW_TEXT);
      const pieces = [];
      while (texts.nextNode()) {
        for (const { 0: piece, index } of texts.currentNode.data.matchAll(/\S+/g)) {
          const range = document.createRange();
          range.setStart(texts.currentNode, index);
          range.setEnd(texts.currentNode, index + piece.length);
          pieces.push({ piece, left: range.getBoundingClientRect().left });
        }
      }
      return pieces.sort((one, other) => one.left - other.left).map(({ piece }) => piece);
    });
    expect(fromTheLeft).toEqual(["acme", "·", "Custom"]);
  });

  it("places an icon at the side its page starts from", async () => {
    const icon = (style) =>
      `<span class="material-symbols-outlined" style="position: absolute; ${style}">search</span>`;
    const page = await openRightToLeft(icon("inset-inline-start: 8px"));
    const fromTheRight = await page
      .locator("span")
      .evaluate((element) => innerWidth - element.getBoundingClientRect().right);
    expect(fromTheRight).toBe(8);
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
