import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterAll, beforeAll, describe, expect, it } from "vite-plus/test";
import { Field, Input, inputClass, Select, Textarea } from "@/ui/Field";
import { launchUiBrowser } from "./helpers/uiBrowser.js";

const h = React.createElement;
const ICON_STUB =
  ".material-symbols-outlined{display:inline-block;width:1em;height:1em;overflow:hidden}";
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
    bodyClass: "fonts-loaded",
    extraCss: ICON_STUB,
    contextOptions: { viewport, reducedMotion },
  });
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

    expect(await fill("rest")).toBe(await color(page, "--surface-3"));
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

  it("dims a disabled, loading or empty field once", async () => {
    const page = await openFields([
      h(
        Field,
        { key: "input", label: "Locked", hint: "Read only" },
        h(Input, { id: "input", disabled: true, defaultValue: "fixed" }),
      ),
      h(Textarea, { key: "textarea", id: "textarea", disabled: true }),
      h(Select, { key: "loading", id: "loading", loading: true }),
      h(Select, { key: "empty", id: "empty" }),
      h("input", { key: "bare", id: "bare", className: inputClass, disabled: true }),
    ]);
    const disabledAlpha = await opacity(page, "--disabled-alpha");
    const disabledFill = await color(page, "--surface-2");

    for (const id of ["input", "textarea", "loading", "empty"]) {
      expect(await computed(page, box(id), "opacity"), id).toBe("1");
      expect(await computed(page, `#${id}`, "opacity"), id).toBe(disabledAlpha);
      expect(await computed(page, box(id), "background-color"), id).toBe(disabledFill);
      expect(await computed(page, box(id), "pointer-events"), id).toBe("none");
    }
    for (const id of ["loading", "empty"]) {
      expect(await computed(page, `#${id} + .material-symbols-outlined`, "opacity"), id).toBe(
        disabledAlpha,
      );
    }
    expect(await computed(page, label("input"), "opacity")).toBe(disabledAlpha);
    expect(await computed(page, ".ui-field-support", "opacity")).toBe(disabledAlpha);
    expect(await computed(page, "#bare", "opacity")).toBe(disabledAlpha);
    await page.context().close();
  });

  it("lets a caller's utilities set width, display, border, padding, alignment and type", async () => {
    const callers = [
      h(Select, { key: "select", id: "select", className: "w-full sm:w-44 xl:hidden" }),
      h("input", {
        key: "bare",
        id: "bare",
        className: `${inputClass} w-44 border-warning font-mono text-xs`,
      }),
      h(Input, { key: "price", id: "price", className: "px-2 text-right" }),
      h(Input, { key: "mono", id: "mono", mono: true }),
      h(Textarea, { key: "notes", id: "notes" }),
    ];
    const page = await openFields(callers, { viewport: TABLET });

    expect(await px(page, box("select"), "width")).toBe(176);
    expect(await px(page, "#bare", "width")).toBe(176);
    expect(await computed(page, "#bare", "border-top-color")).toBe(await color(page, "--warning"));
    expect(await computed(page, "#bare", "border-top-width")).toBe("1px");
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

  it("keeps a Select's label raised on an empty option and the dense height for unlabelled fields only", async () => {
    const page = await openFields(
      [
        h(
          Field,
          { key: "region", label: "Region" },
          h(
            Select,
            { id: "region", defaultValue: "" },
            h("option", { value: "" }, "Choose…"),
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

    expect(await px(page, label("region"), "inset-block-start")).toBe(await size("--space-6"));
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
