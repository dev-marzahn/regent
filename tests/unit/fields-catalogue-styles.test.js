import React, { act } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";
import CustomConfigCard from "@/app/(dashboard)/dashboard/providers/[id]/CustomConfigCard";
import { Button } from "@/ui/Button";
import { Field, Input, inputClass, SearchInput, Textarea } from "@/ui/Field";
import { Select } from "@/ui/Select";
import { mountHappyDom } from "./helpers/happyDom.js";
import { ICON_FOOTPRINT_CSS, launchUiBrowser } from "./helpers/uiBrowser.js";

const h = React.createElement;
const PHONE = { width: 375, height: 812 };
const TABLET = { width: 800, height: 900 };
const DESKTOP = { width: 1280, height: 800 };

const box = (id) => `.ui-field-box:has(> #${id})`;
const label = (id) => `.ui-field-control:has(#${id}) > .ui-field-label`;

let ui;

beforeAll(async () => {
  ui = await launchUiBrowser();
});

afterAll(async () => {
  await ui?.close();
});

async function openFields(children, { viewport = PHONE, reducedMotion = "reduce" } = {}) {
  const markup = renderToStaticMarkup(
    h("form", { id: "form" }, children, h("span", { id: "probe" })),
  );
  return ui.openPage(markup, {
    rootClass: "fonts-loaded",
    extraCss: ICON_FOOTPRINT_CSS,
    contextOptions: { viewport, reducedMotion },
  });
}

async function customConfigMarkup() {
  const dom = mountHappyDom();
  vi.stubGlobal("fetch", async () =>
    Response.json({
      builtinHeaders: { "X-Client": "regent", "X-Region": "eu" },
      headers: { "X-Client": "custom" },
    }),
  );
  try {
    await act(async () => dom.root.render(h(CustomConfigCard, { providerId: "demo" })));
    await act(async () => dom.container.querySelector("button").click());
    return dom.container.innerHTML;
  } finally {
    vi.unstubAllGlobals();
    await dom.cleanup();
  }
}

const computed = (page, selector, property, pseudo) =>
  page.evaluate(
    ([selector, property, pseudo]) =>
      getComputedStyle(document.querySelector(selector), pseudo).getPropertyValue(property),
    [selector, property, pseudo],
  );

const px = async (page, selector, property) =>
  Number.parseFloat(await computed(page, selector, property));

const resolved = async (page, property, value) => {
  await page.evaluate(
    ([property, value]) => document.getElementById("probe").style.setProperty(property, value),
    [property, value],
  );
  return computed(page, "#probe", property);
};

const color = (page, name) => resolved(page, "color", `var(${name})`);
const opacity = (page, name) => resolved(page, "opacity", `var(${name})`);

describe("Fields in Chromium", { tags: ["kind/ui", "feature/ui"] }, () => {
  it("raises the label on focus, input and a programmatic value, and lowers it on form reset", async () => {
    const page = await openFields(
      h(Field, { label: "API key" }, h(Input, { id: "key", placeholder: "sk-..." })),
    );
    const labelMetrics = async () => ({
      top: await px(page, label("key"), "inset-block-start"),
      size: await px(page, label("key"), "font-size"),
    });
    const resting = await labelMetrics();
    const expectRaised = async () => {
      const metrics = await labelMetrics();
      expect(metrics.top).toBeLessThan(resting.top);
      expect(metrics.size).toBeLessThan(resting.size);
    };

    await page.focus("#key");
    await expectRaised();

    await page.evaluate(() => document.getElementById("key").blur());
    expect(await labelMetrics()).toEqual(resting);

    await page.evaluate(() => {
      document.getElementById("key").value = "sk-programmatic";
    });
    await expectRaised();

    await page.evaluate(() => document.getElementById("form").reset());
    expect(await labelMetrics()).toEqual(resting);
    await page.context().close();
  });

  it("shows rest, hover, focus and invalid fills and edges", async () => {
    const page = await openFields([
      h(Field, { key: "rest", label: "API key" }, h(Input, { id: "rest" })),
      h(
        Field,
        { key: "invalid", label: "Endpoint", error: "Invalid URL" },
        h(Input, { id: "invalid", defaultValue: "bad" }),
      ),
    ]);
    const fill = (id) => computed(page, box(id), "background-color");
    const layerOpacity = (id) => computed(page, box(id), "opacity", "::after");

    expect(await fill("rest")).toBe(await color(page, "--container-high"));
    expect(await layerOpacity("rest")).toBe("0");

    await page.hover(box("rest"));
    expect(await layerOpacity("rest")).toBe(await opacity(page, "--state-layer-hover"));

    await page.focus("#rest");
    expect(await fill("rest")).toBe(await color(page, "--surface"));
    expect(await layerOpacity("rest")).toBe("0");
    const focusEdge = await computed(page, box("rest"), "box-shadow");
    expect(focusEdge).toContain(await color(page, "--accent"));
    expect(focusEdge).toContain("inset");

    expect(await fill("invalid")).toBe(await color(page, "--danger-container"));
    expect(await computed(page, box("invalid"), "color")).toBe(
      await color(page, "--on-danger-container"),
    );
    expect(await computed(page, label("invalid"), "color")).toBe(
      await color(page, "--danger-text"),
    );

    await page.focus("#invalid");
    expect(await fill("invalid")).toBe(await color(page, "--surface"));
    expect(await computed(page, box("invalid"), "box-shadow")).toContain(
      await color(page, "--danger"),
    );
    await page.context().close();
  });

  it("gives a bare field's placeholder the full-strength subtle colour", async () => {
    const page = await openFields(
      h("input", { id: "bare", className: inputClass, placeholder: "Header-Name" }),
    );
    expect(await computed(page, "#bare", "color", "::placeholder")).toBe(
      await color(page, "--text-subtle"),
    );
    await page.context().close();
  });

  it("dims a disabled field once", async () => {
    const page = await openFields([
      h(
        Field,
        { key: "input", label: "Locked", hint: "Read only" },
        h(Input, { id: "input", disabled: true, defaultValue: "fixed" }),
      ),
      h(Textarea, { key: "textarea", id: "textarea", disabled: true }),
      h(Select, { key: "select", id: "select", disabled: true }, h("option", null, "One")),
      h(SearchInput, {
        key: "search",
        id: "search",
        disabled: true,
        value: "",
        onChange: () => {},
        shortcut: "/",
      }),
      h("input", { key: "bare", id: "bare", className: inputClass, disabled: true }),
    ]);
    const disabledAlpha = await opacity(page, "--disabled-alpha");
    const disabledFill = await color(page, "--surface-2");

    for (const id of ["input", "textarea", "select", "search"]) {
      expect(await computed(page, box(id), "opacity"), id).toBe("1");
      expect(await computed(page, `#${id}`, "opacity"), id).toBe(disabledAlpha);
      expect(await computed(page, box(id), "background-color"), id).toBe(disabledFill);
      expect(await computed(page, box(id), "pointer-events"), id).toBe("none");
    }
    for (const faded of [
      "#select ~ .material-symbols-outlined",
      `${box("search")} kbd`,
      label("input"),
      ".ui-field-support",
      "#bare",
    ]) {
      expect(await computed(page, faded, "opacity"), faded).toBe(disabledAlpha);
    }
    await page.context().close();
  });

  it("keeps a loading or empty Select's fill and full-strength mark, with a subtle value", async () => {
    const page = await openFields([
      h(
        Field,
        { key: "loading", label: "Region" },
        h(Select, { id: "loading", loading: true }, h("option", { value: "eu" }, "Europe")),
      ),
      h(Field, { key: "empty", label: "Region" }, h(Select, { id: "empty" })),
    ]);
    const subtle = await color(page, "--text-subtle");
    for (const [id, text] of [
      ["loading", "Loading options"],
      ["empty", "Nothing to choose yet"],
    ]) {
      expect(await page.locator(`#${id}`).textContent()).toBe(text);
      expect(await computed(page, box(id), "background-color"), id).toBe(
        await color(page, "--container-high"),
      );
      expect(await computed(page, `#${id}`, "color"), id).toBe(subtle);
      for (const part of [`#${id}`, `${box(id)} > :last-child`, label(id)]) {
        expect(await computed(page, part, "opacity"), part).toBe("1");
      }
    }
    await page.context().close();
  });

  it("rests an unset Select's label like an empty Input's and shows the whole placeholder on focus", async () => {
    const page = await openFields(
      h("div", { style: { width: 155 } }, [
        h(Field, { key: "input", label: "Alias" }, h(Input, { id: "input" })),
        h(
          Field,
          { key: "region", label: "Region" },
          h(
            Select,
            { id: "region", placeholder: "Choose a region", value: "" },
            h("option", { value: "eu" }, "Europe"),
          ),
        ),
        h(
          Field,
          { key: "chosen", label: "Region" },
          h(
            Select,
            { id: "chosen", placeholder: "Choose a region", value: "eu" },
            h("option", { value: "eu" }, "Europe"),
          ),
        ),
      ]),
    );
    const top = (id) => px(page, label(id), "inset-block-start");
    const height = (id) => px(page, box(id), "height");
    const resting = await top("input");
    const oneLine = await height("input");
    expect(await top("region")).toBe(resting);
    expect(await height("region")).toBe(oneLine);
    expect(await computed(page, "#region", "color")).toBe("rgba(0, 0, 0, 0)");

    await page.focus("#region");
    expect(await top("region")).toBeLessThan(resting);
    expect(await computed(page, "#region", "color")).toBe(await color(page, "--text-subtle"));
    expect(await height("region")).toBe(oneLine + (await px(page, "#region", "line-height")));

    expect(await height("chosen")).toBe(oneLine);
    expect(await top("chosen")).toBeLessThan(resting);
    expect(await computed(page, "#chosen", "color")).toBe(await color(page, "--text"));
    await page.context().close();
  });

  it("wraps a narrow Select's waiting text clear of its label and keeps a long chosen value on one line", async () => {
    const chosen = h("option", { value: "key" }, "Production key for the billing team");
    const page = await openFields(
      h("div", { style: { width: 155 } }, [
        h(Field, { key: "empty", label: "Region" }, h(Select, { id: "empty" })),
        h(Select, { key: "bare-empty", id: "bare-empty" }),
        h(Select, { key: "disabled-empty", id: "disabled-empty", disabled: true }),
        h(Field, { key: "chosen", label: "API key" }, h(Select, { id: "chosen" }, chosen)),
        h(Select, { key: "bare-chosen", id: "bare-chosen" }, chosen),
        h(Field, { key: "input", label: "Alias" }, h(Input, { id: "input" })),
        h(Input, { key: "bare-input", id: "bare-input" }),
      ]),
    );
    const height = (id) => px(page, box(id), "height");
    for (const viewport of [PHONE, DESKTOP]) {
      await page.setViewportSize(viewport);
      const line = await px(page, "#empty", "line-height");
      const labelBottom =
        (await px(page, label("empty"), "inset-block-start")) +
        (await px(page, label("empty"), "height"));
      expect(await px(page, "#empty", "padding-top")).toBeGreaterThanOrEqual(labelBottom);
      expect(await height("empty")).toBe((await height("input")) + line);
      expect(await height("bare-empty")).toBe((await height("bare-input")) + line);
      expect(await height("disabled-empty")).toBe(await height("bare-empty"));
      expect(await height("chosen")).toBe(await height("input"));
      expect(await height("bare-chosen")).toBe(await height("bare-input"));
    }
    await page.context().close();
  });

  it("starts a value under its label, level with it, at both densities", async () => {
    const page = await openFields([
      h(Field, { key: "input", label: "Alias" }, h(Input, { id: "input", defaultValue: "a" })),
      h(Field, { key: "notes", label: "Notes" }, h(Textarea, { id: "notes", defaultValue: "a" })),
    ]);
    for (const viewport of [PHONE, DESKTOP]) {
      await page.setViewportSize(viewport);
      for (const id of ["input", "notes"]) {
        const { raised, control } = await page.evaluate(
          ([label, id]) => {
            const rect = (el) => el.getBoundingClientRect().toJSON();
            return {
              raised: rect(document.querySelector(label)),
              control: rect(document.getElementById(id)),
            };
          },
          [label(id), id],
        );
        expect(control.left, id).toBe(raised.left);
        if (id === "notes") {
          expect(control.top + (await px(page, "#notes", "padding-top"))).toBe(raised.bottom);
        }
      }
    }
    await page.context().close();
  });

  it("stops the loading arcs under reduced motion", async () => {
    const arcs = async (reducedMotion) => {
      const page = await openFields(
        [
          h(Select, { key: "select", id: "select", loading: true }),
          h(Button, { key: "button", id: "button", loading: true }, "Save"),
        ],
        { reducedMotion },
      );
      const names = [
        await computed(page, `${box("select")} > :last-child`, "animation-name"),
        await computed(page, "#button .ui-busy-indicator > *", "animation-name"),
      ];
      await page.context().close();
      return names;
    };
    expect(await arcs("no-preference")).toEqual(["spin", "spin"]);
    expect(await arcs("reduce")).toEqual(["none", "none"]);
  });

  it("lets a caller's utilities set width, display, padding, alignment and type", async () => {
    const callers = [
      h(Select, { key: "select", id: "select", className: "w-full sm:w-44 xl:hidden" }),
      h("input", {
        key: "bare",
        id: "bare",
        className: `${inputClass} w-44 font-mono text-xs`,
      }),
      h(Input, { key: "price", id: "price", className: "px-2 text-right" }),
      h(Input, { key: "mono", id: "mono", mono: true }),
      h(Textarea, { key: "notes", id: "notes" }),
    ];
    const page = await openFields(callers, { viewport: TABLET });

    expect(await px(page, box("select"), "width")).toBe(176);
    expect(await px(page, "#bare", "width")).toBe(176);
    expect(await computed(page, "#bare", "font-size")).toBe("12px");
    expect(await computed(page, box("price"), "padding-left")).toBe("8px");
    expect(await computed(page, "#price", "text-align")).toBe("right");
    expect(await computed(page, "#mono", "font-family")).toContain("JetBrains Mono");
    expect(await computed(page, box("notes"), "align-items")).toBe("flex-start");
    expect(await computed(page, box("notes"), "padding-top")).toBe("12px");

    await page.setViewportSize(DESKTOP);
    expect(await computed(page, box("select"), "display")).toBe("none");
    await page.context().close();
  });

  it("edges an overridden custom header in warning, at rest and under focus, and no other", async () => {
    const page = await openFields(
      h("div", { dangerouslySetInnerHTML: { __html: await customConfigMarkup() } }),
    );
    const warning = await color(page, "--warning");
    const edge = (selector) => computed(page, selector, "box-shadow");
    const overridden = 'input[title="Overridden"]';
    const untouched = 'input[title="Registry default"]';

    expect(await edge(overridden)).toContain(warning);
    expect(await edge(untouched)).not.toContain(warning);
    await page.focus(overridden);
    expect(await edge(overridden)).toContain(warning);
    expect(await edge(overridden)).not.toContain(await color(page, "--accent"));
    await page.context().close();
  });

  it("keeps a labelled raw textarea's text clear of its label when the caller sets padding", async () => {
    const page = await openFields(
      h(
        Field,
        { label: "Proxy list" },
        h("textarea", {
          id: "raw",
          className: `${inputClass} h-auto min-h-[180px] py-2 font-mono text-xs`,
        }),
      ),
    );
    for (const viewport of [PHONE, DESKTOP]) {
      await page.setViewportSize(viewport);
      const labelBottom = await page.evaluate(() => {
        const label = document.querySelector(".ui-field-label").getBoundingClientRect();
        const textarea = document.getElementById("raw").getBoundingClientRect();
        return label.bottom - textarea.top;
      });
      expect(await px(page, "#raw", "padding-top")).toBeGreaterThanOrEqual(labelBottom);
      expect(await computed(page, "#raw", "padding-bottom")).toBe("8px");
      expect(await px(page, "#raw", "height")).toBe(180);
    }
    await page.context().close();
  });

  it("shows the text cursor on text fields and the pointer on selects and buttons", async () => {
    const page = await openFields([
      h(Input, { key: "input", id: "input" }),
      h(Textarea, { key: "textarea", id: "textarea" }),
      h("input", { key: "bare", id: "bare", className: inputClass }),
      h(Select, { key: "select", id: "select" }, h("option", null, "One")),
      h("button", { key: "button", id: "button", type: "button", className: inputClass }, "Browse"),
    ]);
    for (const selector of [box("input"), box("textarea"), "#bare"]) {
      expect(await computed(page, selector, "cursor"), selector).toBe("text");
    }
    for (const selector of [box("select"), "#button"]) {
      expect(await computed(page, selector, "cursor"), selector).toBe("pointer");
    }
    await page.context().close();
  });

  it("keeps a Select's label raised on an option with an empty value and the dense height for unlabelled fields only", async () => {
    const page = await openFields(
      [
        h(
          Field,
          { key: "region", label: "Region" },
          h(
            Select,
            { id: "region", value: "" },
            h("option", { value: "" }, "Auto-detect"),
            h("option", { value: "ap", disabled: true }, "APAC"),
          ),
        ),
        h(Input, { key: "bare", id: "bare" }),
      ],
      { viewport: DESKTOP },
    );
    const height = (selector) =>
      page.evaluate(
        (selector) => document.querySelector(selector).getBoundingClientRect().height,
        selector,
      );
    const size = async (name) =>
      Number.parseFloat(await resolved(page, "min-height", `var(${name})`));

    expect(await px(page, label("region"), "inset-block-start")).toBe(await size("--space-8"));
    expect(await computed(page, box("region"), "pointer-events")).toBe("auto");
    expect(await height(box("region"))).toBeGreaterThanOrEqual(await size("--target-touch"));
    expect(await height(box("bare"))).toBe(await size("--target-dense"));
    await page.context().close();
  });

  it("lets the whole height of an unlabelled field take a tap on a phone", async () => {
    const page = await openFields([
      h(Input, { key: "input", id: "input" }),
      h(Select, { key: "select", id: "select" }, h("option", null, "One")),
    ]);
    for (const id of ["input", "select"]) {
      const contentHeight = await px(page, box(id), "height");
      const borders =
        (await px(page, box(id), "border-top-width")) +
        (await px(page, box(id), "border-bottom-width"));
      expect(await px(page, `#${id}`, "height"), id).toBe(contentHeight - borders);
    }
    await page.context().close();
  });

  it("animates the label and support text, and stops under reduced motion", async () => {
    const durations = async (reducedMotion) => {
      const page = await openFields(
        h(Field, { label: "API key", hint: "Keep it secret" }, h(Input, {})),
        { reducedMotion },
      );
      const result = [];
      for (const selector of [".ui-field-label", ".ui-field-support-wrap", ".ui-field-support"]) {
        const value = await computed(page, selector, "transition-duration");
        result.push(...value.split(", ").map(Number.parseFloat));
      }
      await page.context().close();
      return result;
    };

    expect((await durations("no-preference")).every((seconds) => seconds > 0)).toBe(true);
    expect((await durations("reduce")).every((seconds) => seconds === 0)).toBe(true);
  });
});
