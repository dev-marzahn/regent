import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vite-plus/test";
import Toggle from "@/shared/components/Toggle";
import { AddButton, Button, IconButton } from "@/ui/Button";
import { Field, Input, SearchInput, Textarea } from "@/ui/Field";
import { FilterChip } from "@/ui/Filter";
import { ListAddRow, ListGroup, ListRow } from "@/ui/ListRow";
import { ExpandablePanel } from "@/ui/Panel";
import { ProviderLogo } from "@/ui/ProviderLogo";
import { Segmented } from "@/ui/Segmented";
import { Select } from "@/ui/Select";
import { SettingRow } from "@/ui/SettingRow";
import { ListSkeleton } from "@/ui/Skeleton";
import { Switch } from "@/ui/Switch";
import { WorkbenchOverviewRow } from "@/ui/Workbench";
import { embeddedFont, ICON_FOOTPRINT_CSS, launchUiBrowser, tokenOf } from "./helpers/uiBrowser.js";

const h = React.createElement;
const ignore = () => {};
const REACH = 3;
const SMALLEST_WITHOUT_ZOOM = 16;

const button = (props = {}) => h(Button, props, "New");
const input = h(Input, { defaultValue: "a" });
const select = h(Select, { value: "eu", onChange: ignore }, h("option", { value: "eu" }, "Europe"));
const search = h(SearchInput, { placeholder: "Search", value: "", onChange: ignore });
const tabs = h(Segmented, {
  label: "Period",
  value: "Day",
  onChange: ignore,
  options: ["Day", "Week", "Month"].map((value) => ({ value, label: value })),
});
const chip = h(FilterChip, { label: "Model" });
const toggle = { checked: true, onChange: ignore };
const logo = h(ProviderLogo, { name: "OpenAI", size: "row" });
const row = h(ListRow, { title: "OpenAI", subtitle: "2 accounts", leading: logo });

const EQUALLY_HIGH = [
  [
    "--control-s",
    [
      ["Button", button(), ".ui-button"],
      ["IconButton", h(IconButton, { icon: "more", label: "More" }), ".ui-button"],
      ["AddButton", h(AddButton, null, "Add"), ".ui-button"],
      ["Input", input, ".ui-field-box"],
      ["Input, name above", h(Field, { label: "Key", labelAbove: true }, input), ".ui-field-box"],
      ["Select", select, ".ui-field-box"],
      ["SearchInput", search, ".ui-field-box"],
      ["Segmented", tabs, ".ui-segmented"],
      ["Expandable header", h(ExpandablePanel, { title: "More" }), "[aria-expanded]"],
    ],
  ],
  [
    "--control-m",
    [
      ["Input, name inside", h(Field, { label: "Key" }, input), ".ui-field-box"],
      ["Select, name inside", h(Field, { label: "Region" }, select), ".ui-field-box"],
      ["ListAddRow", h(ListAddRow, { onClick: ignore }, "Add"), ".ui-button"],
    ],
  ],
  [
    "--cf-list-row",
    [
      ["ListRow", row, ".ui-list-row"],
      ["ListRow without a picture", h(ListRow, { title: "OpenAI" }), ".ui-list-row"],
      ["SettingRow", h(SettingRow, { title: "Theme" }), ":scope > *"],
      ["SettingRow, switch", h(SettingRow, { title: "Theme", toggle }), "[role=switch]"],
    ],
  ],
];

const TAPPED = [
  ["Button", button(), ".ui-button"],
  ["Input", input, "input"],
  ["Select", select, "[role=combobox]"],
  ["SearchInput", search, "input"],
  ["Segmented", tabs, "[role=radio]"],
  ["FilterChip", chip, "button"],
  ["Expandable header", h(ExpandablePanel, { title: "More" }), "[aria-expanded]"],
];

let ui;
let page;

beforeAll(async () => {
  ui = await launchUiBrowser();
});

afterEach(async () => {
  await page?.context().close();
});

afterAll(async () => {
  await ui?.close();
});

async function open(width, children, extraCss = "") {
  page = await ui.openPage(renderToStaticMarkup(h("main", { className: "p-4" }, children)), {
    extraCss: ICON_FOOTPRINT_CSS + extraCss,
    contextOptions: { viewport: { width, height: 800 }, reducedMotion: "reduce" },
  });
}

const boxOf = (selector) => page.locator(selector).first().boundingBox();

describe("sizes of the shared parts in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it.each(
    EQUALLY_HIGH.flatMap(([size, parts]) => [375, 1440].map((width) => [size, width, parts])),
  )("makes every part of size %s that high at %i", async (size, width, parts) => {
    await open(
      width,
      parts.map(([name, part]) => h("div", { key: name, "data-part": name }, part)),
    );
    const heights = await page.evaluate(
      (selectors) =>
        selectors.map(([name, selector]) => {
          const part = document.querySelector(`[data-part="${name}"]`).querySelector(selector);
          return [name, part.getBoundingClientRect().height];
        }),
      parts.map(([name, , selector]) => [name, selector]),
    );
    const high = await tokenOf(page, size);
    expect(heights).toEqual(parts.map(([name]) => [name, high]));
  });

  it("makes the overview row on a phone as high as the rows below it", async () => {
    await open(375, [
      h(WorkbenchOverviewRow, { key: "overview", icon: "dns", subtitle: "All" }),
      h("div", { key: "row", id: "row" }, row),
    ]);
    expect((await boxOf("button")).height).toBe((await boxOf("#row > *")).height);
  });

  it.each([375, 1440])(
    "grows S parts with enlarged type at %i, fields all alike",
    async (width) => {
      const parts = [button(), input, select, search].map((part, key) => h("div", { key }, part));
      await open(width, parts, "html { font-size: 200% }");
      const { fields, room } = await page.evaluate(() => {
        const button = document.querySelector(".ui-button");
        return {
          fields: [...document.querySelectorAll(".ui-field-box")].map((el) => el.offsetHeight),
          room: button.clientHeight - Number.parseFloat(getComputedStyle(button).lineHeight),
        };
      });
      expect(new Set(fields).size).toBe(1);
      expect(room).toBeGreaterThanOrEqual(0);
    },
  );

  it.each(TAPPED)(
    "takes a press on %s just outside it on a phone only",
    async (_, part, control) => {
      const pressedOutside = async (width) => {
        await open(width, part);
        const looks = await page.evaluate((selector) => {
          const el = document.querySelector(selector);
          const look = el.closest(".ui-segmented, .ui-field-box") ?? el;
          const { left, top, bottom, width: wide } = look.getBoundingClientRect();
          const x = el === look ? left + wide / 2 : el.getBoundingClientRect().left + 20;
          return { x, top, bottom };
        }, control);
        return page.evaluate(
          ([selector, { x, top, bottom }, reach]) =>
            [top - reach, bottom + reach].map(
              (y) => document.elementFromPoint(x, y)?.closest(selector) !== null,
            ),
          [control, looks, REACH],
        );
      };
      expect(await pressedOutside(375)).toEqual([true, true]);
      await page.context().close();
      expect(await pressedOutside(1440)).toEqual([false, false]);
    },
  );

  it("gives each tab a whole tap area inside tabs that scroll", async () => {
    await open(375, h("div", { style: { width: 120 } }, tabs));
    const { areas, scrollsDown } = await page.evaluate(() => {
      const scroller = document.querySelector(".ui-segment-scroller");
      const { top, bottom } = scroller.getBoundingClientRect();
      return {
        scrollsDown: scroller.scrollHeight > scroller.clientHeight,
        areas: [...document.querySelectorAll("[role=radio] > [data-hit-area]")].map((el) => {
          const area = el.getBoundingClientRect();
          return {
            width: area.width,
            height: Math.min(area.bottom, bottom) - Math.max(area.top, top),
          };
        }),
      };
    });
    expect(scrollsDown).toBe(false);
    const target = await tokenOf(page, "--target-touch");
    for (const area of areas) {
      expect(area.width).toBeGreaterThanOrEqual(target);
      expect(area.height).toBeGreaterThanOrEqual(target);
    }
  });

  it.each([375, 1440])("puts the rows where the placeholder had them at %i", async (width) => {
    await open(width, [
      h("div", { key: "loading", id: "loading" }, h(ListSkeleton, { rows: 1 })),
      h("div", { key: "loaded", id: "loaded" }, h(ListGroup, { title: "Working" }, row)),
    ]);
    const layout = (id) =>
      page.evaluate((id) => {
        const list = document.getElementById(id);
        const group = list.querySelector(".ui-list-group").getBoundingClientRect();
        const place = (el) => {
          const { x, y, height } = el.getBoundingClientRect();
          return { x, y: y - group.y, height };
        };
        const placed = list.querySelector(".ui-list-row");
        const picture = placed.querySelector(".skeleton, [role=img]");
        return { group: group.height, row: place(placed), picture: place(picture) };
      }, id);
    expect(await layout("loading")).toEqual(await layout("loaded"));
  });

  it("keeps a row with a mono name as high as the others", async () => {
    const name = h("span", { className: "font-mono" }, "demo-fast");
    const fonts = `
      ${embeddedFont("Embedded Inter", "inter/Inter-Medium.woff2")}
      ${embeddedFont("Embedded Mono", "jetbrains-mono/JetBrainsMono-Regular.woff2")}
      :root {
        --type-title-medium-family: "Embedded Inter";
        --type-body-medium-family: "Embedded Inter";
        --elizabeth-font-mono: "Embedded Mono";
      }
    `;
    const rowOf = (id, text) =>
      h("div", { key: id, id }, h(ListRow, { title: text, subtitle: text }));
    await open(375, [rowOf("mono", name), rowOf("plain", "demo-fast")], fonts);
    await page.evaluate(() => document.fonts.ready);
    expect((await boxOf("#mono > *")).height).toBe((await boxOf("#plain > *")).height);
  });

  it.each([
    ["Switch", h(Switch, { ...toggle, label: "Routing" })],
    ["small old Toggle", h(Toggle, { ...toggle, size: "sm" })],
  ])("gives a %s a whole tap area on a phone", async (_, part) => {
    await open(375, part);
    const target = await tokenOf(page, "--target-touch");
    const area = await boxOf("[role=switch] > [data-hit-area]");
    expect(area.width).toBeGreaterThanOrEqual(target);
    expect(area.height).toBeGreaterThanOrEqual(target);
  });

  it("stands a field's name above it, with the placeholder showing at rest", async () => {
    const address = h(Input, { placeholder: "https://regent.example.com" });
    await open(375, h(Field, { label: "Custom address", labelAbove: true }, address));
    const name = await boxOf(".ui-field-label");
    const field = await boxOf(".ui-field-box");
    expect(field.y).toBeGreaterThanOrEqual(name.y + name.height);
    const placeholder = await page.evaluate(
      () => getComputedStyle(document.querySelector("input"), "::placeholder").opacity,
    );
    expect(placeholder).toBe("1");
    await page.getByText("Custom address").click();
    expect(await page.evaluate(() => document.activeElement.tagName)).toBe("INPUT");
  });

  it.each([true, false])(
    "starts a field's hint where its value starts, name above: %s",
    async (labelAbove) => {
      await open(375, h(Field, { label: "Key", labelAbove, hint: "Shown once" }, input));
      const hintStart = await page.evaluate(() => {
        const text = document.createRange();
        text.selectNodeContents(document.querySelector(".ui-field-support"));
        return text.getBoundingClientRect().x;
      });
      expect(hintStart).toBe((await boxOf("input")).x);
    },
  );

  it("sets typed text on a phone large enough that iOS doesn't zoom in, in mono too", async () => {
    await open(375, [
      h(Input, { key: "input" }),
      h(Input, { key: "mono", mono: true }),
      h(Textarea, { key: "textarea", mono: true }),
      h(SearchInput, { key: "search", value: "", onChange: ignore }),
      h(Field, { key: "above", label: "Name", labelAbove: true }, h(Input)),
    ]);
    const sizes = await page.evaluate(() =>
      [...document.querySelectorAll("input, textarea")].map((el) =>
        Number.parseFloat(getComputedStyle(el).fontSize),
      ),
    );
    expect(Math.min(...sizes)).toBeGreaterThanOrEqual(SMALLEST_WITHOUT_ZOOM);
  });

  it.each([
    [375, false],
    [768, true],
    [1440, true],
  ])("shows the search's / at %i: %s", async (width, shown) => {
    await open(width, h(SearchInput, { value: "", onChange: ignore, shortcut: "/" }));
    expect(await page.locator("kbd").isVisible()).toBe(shown);
  });
});
