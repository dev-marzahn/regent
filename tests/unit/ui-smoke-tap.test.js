import { createElement as h } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { Window } from "happy-dom";
import LegacyButton from "@/shared/components/Button";
import { Button, IconButton } from "@/ui/Button";
import { Checkbox } from "@/ui/Checkbox";
import { Field, Input } from "@/ui/Field";
import { FilterChip } from "@/ui/Filter";
import { LinkBelow } from "@/ui/LinkBelow";
import { Select } from "@/ui/Select";
import { Switch } from "@/ui/Switch";
import { Tag } from "@/ui/Tag";
import { runPageChecks } from "../../scripts/ui-smoke/page-checks.mjs";

const planSelect = h(
  Select,
  { value: "basic", onChange: () => {} },
  h("option", { value: "basic" }, "Basic"),
);

const GLOBAL_KEYS = ["window", "document", "getComputedStyle"];

function rect(left, top, width, height) {
  return {
    left,
    top,
    right: left + width,
    bottom: top + height,
    width,
    height,
    x: left,
    y: top,
    toJSON() {
      return this;
    },
  };
}

function defaultStyle(overrides = {}) {
  return {
    display: "inline-flex",
    visibility: "visible",
    opacity: "1",
    position: "relative",
    pointerEvents: "auto",
    overflowX: "visible",
    overflowY: "visible",
    content: "none",
    left: "auto",
    top: "auto",
    right: "auto",
    bottom: "auto",
    borderLeftWidth: "0px",
    borderTopWidth: "0px",
    borderRightWidth: "0px",
    borderBottomWidth: "0px",
    ...overrides,
  };
}

describe("ui-smoke mobile tap check", () => {
  let win;
  let saved;
  let styles;
  let pseudos;

  beforeEach(() => {
    saved = new Map(GLOBAL_KEYS.map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
    win = new Window({ url: "http://localhost:20137/dashboard" });
    styles = new WeakMap();
    pseudos = new WeakMap();
    globalThis.window = win;
    globalThis.document = win.document;
    globalThis.getComputedStyle = (el, pseudo) => {
      if (pseudo) return defaultStyle(pseudos.get(el)?.[pseudo]);
      return defaultStyle(styles.get(el));
    };
  });

  afterEach(() => {
    win.close();
    for (const [k, d] of saved) {
      if (d) Object.defineProperty(globalThis, k, d);
      else delete globalThis[k];
    }
  });

  function box(el, bounds, styleOverrides = {}, pseudoOverrides = {}) {
    el.getBoundingClientRect = () => bounds;
    styles.set(el, styleOverrides);
    if (Object.keys(pseudoOverrides).length) pseudos.set(el, pseudoOverrides);
    return el;
  }

  it("passes Button, Switch and Checkbox whose touch span reaches 48px", () => {
    const button = document.createElement("button");
    button.setAttribute("aria-label", "Save");
    box(button, rect(16, 16, 32, 32));
    const buttonHit = document.createElement("span");
    box(buttonHit, rect(8, 8, 48, 48), { position: "absolute" });
    button.appendChild(buttonHit);
    document.body.appendChild(button);

    const toggle = document.createElement("button");
    toggle.setAttribute("role", "switch");
    toggle.setAttribute("aria-label", "Enable provider");
    box(toggle, rect(100, 20, 44, 28));
    const switchHit = document.createElement("span");
    box(switchHit, rect(98, 10, 48, 48), { position: "absolute" });
    const switchHalo = document.createElement("span");
    box(switchHalo, rect(98, 10, 48, 48), { position: "absolute", pointerEvents: "none" });
    toggle.append(switchHit, switchHalo);
    document.body.appendChild(toggle);

    const label = document.createElement("label");
    box(label, rect(200, 24, 20, 20));
    const checkboxHit = document.createElement("span");
    box(checkboxHit, rect(186, 10, 48, 48), { position: "absolute" });
    const input = document.createElement("input");
    input.type = "checkbox";
    input.setAttribute("aria-label", "Select row");
    box(input, rect(200, 24, 1, 1), { position: "absolute" });
    label.append(checkboxHit, input);
    document.body.appendChild(label);

    const chip = document.createElement("button");
    chip.setAttribute("aria-label", "Filter status");
    box(chip, rect(260, 20, 72, 32));
    const chipHit = document.createElement("span");
    box(chipHit, rect(260, 12, 72, 48), { position: "absolute" });
    chip.appendChild(chipHit);
    document.body.appendChild(chip);

    expect(runPageChecks({ minTap: 40, selector: null })).toEqual([]);
  });

  it("reports controls whose real tap area is under 40x40, ignoring decorative overlays", () => {
    const bare = document.createElement("button");
    bare.setAttribute("aria-label", "Bare small");
    box(bare, rect(10, 10, 32, 32));
    document.body.appendChild(bare);

    const decorativeChild = document.createElement("button");
    decorativeChild.setAttribute("aria-label", "Halo only");
    box(decorativeChild, rect(60, 10, 32, 32));
    const halo = document.createElement("span");
    box(halo, rect(52, 2, 48, 48), { position: "absolute", pointerEvents: "none" });
    decorativeChild.appendChild(halo);
    document.body.appendChild(decorativeChild);

    const decorativePseudo = document.createElement("button");
    decorativePseudo.setAttribute("aria-label", "State layer only");
    box(
      decorativePseudo,
      rect(110, 10, 32, 32),
      {},
      {
        "::after": {
          content: '""',
          position: "absolute",
          pointerEvents: "none",
          left: "-8px",
          top: "-8px",
          right: "-8px",
          bottom: "-8px",
        },
      },
    );
    document.body.appendChild(decorativePseudo);

    const clipped = document.createElement("button");
    clipped.setAttribute("aria-label", "Clipped span");
    box(clipped, rect(160, 10, 32, 32), { overflowX: "hidden", overflowY: "hidden" });
    const clippedHit = document.createElement("span");
    box(clippedHit, rect(152, 2, 48, 48), { position: "absolute" });
    clipped.appendChild(clippedHit);
    document.body.appendChild(clipped);

    const smallCheckboxLabel = document.createElement("label");
    box(smallCheckboxLabel, rect(210, 10, 20, 20));
    const smallInput = document.createElement("input");
    smallInput.type = "checkbox";
    smallInput.setAttribute("aria-label", "Tiny checkbox");
    box(smallInput, rect(210, 10, 1, 1), { position: "absolute" });
    smallCheckboxLabel.appendChild(smallInput);
    document.body.appendChild(smallCheckboxLabel);

    expect(runPageChecks({ minTap: 40, selector: null })).toEqual([
      { check: "tap", detail: 'button "Bare small"', extra: "32x32" },
      { check: "tap", detail: 'button "Halo only"', extra: "32x32" },
      { check: "tap", detail: 'button "State layer only"', extra: "32x32" },
      { check: "tap", detail: 'button "Clipped span"', extra: "32x32" },
      { check: "tap", detail: 'input "Tiny checkbox"', extra: "20x20" },
    ]);
  });

  it("counts an interactive pseudo-element overlay that accepts pointer events", () => {
    const button = document.createElement("button");
    button.setAttribute("aria-label", "Legacy pseudo hit");
    box(
      button,
      rect(10, 10, 32, 32),
      {},
      {
        "::after": {
          content: '""',
          position: "absolute",
          pointerEvents: "auto",
          left: "-8px",
          top: "-8px",
          right: "-8px",
          bottom: "-8px",
        },
      },
    );
    document.body.appendChild(button);

    expect(runPageChecks({ minTap: 40, selector: null })).toEqual([]);
  });

  it("still reports a 32x32 button with an absolute badge or thin edge strips", () => {
    const badged = document.createElement("button");
    badged.setAttribute("aria-label", "Notifications");
    box(badged, rect(16, 16, 32, 32));
    const badge = document.createElement("span");
    box(badge, rect(40, 6, 18, 18), { position: "absolute" });
    badged.appendChild(badge);
    document.body.appendChild(badged);

    const striped = document.createElement("button");
    striped.setAttribute("aria-label", "Striped");
    box(striped, rect(100, 16, 32, 32));
    const topStrip = document.createElement("span");
    box(topStrip, rect(100, 8, 32, 4), { position: "absolute" });
    const rightStrip = document.createElement("span");
    box(rightStrip, rect(136, 16, 4, 32), { position: "absolute" });
    striped.append(topStrip, rightStrip);
    document.body.appendChild(striped);

    expect(runPageChecks({ minTap: 40, selector: null })).toEqual([
      { check: "tap", detail: 'button "Notifications"', extra: "32x32" },
      { check: "tap", detail: 'button "Striped"', extra: "32x32" },
    ]);
  });

  it("does not clip an absolute touch span to a non-positioned overflow ancestor", () => {
    const button = document.createElement("button");
    button.setAttribute("aria-label", "Wrapped touch span");
    box(button, rect(16, 16, 32, 32), { position: "relative" });
    const wrapper = document.createElement("span");
    box(wrapper, rect(16, 16, 32, 32), {
      position: "static",
      overflowX: "hidden",
      overflowY: "hidden",
    });
    const hit = document.createElement("span");
    box(hit, rect(8, 8, 48, 48), { position: "absolute" });
    wrapper.appendChild(hit);
    button.appendChild(wrapper);
    document.body.appendChild(button);

    expect(runPageChecks({ minTap: 40, selector: null })).toEqual([]);
  });

  function control(label, left, { size = 40, reach = 48, parent = document.body } = {}) {
    const button = document.createElement("button");
    button.setAttribute("aria-label", label);
    box(button, rect(left, 100, size, size));
    const span = document.createElement("span");
    span.setAttribute("data-hit-area", "true");
    const spare = (reach - size) / 2;
    box(span, rect(left - spare, 100 - spare, reach, reach), { position: "absolute" });
    button.append(span);
    parent.append(button);
  }

  it("reports neighbours whose tap areas overlap, not ones that meet", () => {
    control("Edit", 100);
    control("Delete", 142);
    control("Copy", 190);

    expect(runPageChecks({ minTap: 40 })).toEqual([
      {
        check: "tap-overlap",
        detail: 'button "Edit" and button "Delete"',
        extra: "share 6x48",
      },
    ]);
  });

  it.each([
    ["Button", h(Button, null, "Save")],
    ["Button as a link", h(Button, { href: "/file", download: "file" }, "Download")],
    [
      "the × of a Tag",
      h(Tag, { name: "demo", remove: { label: "Remove demo", onClick: () => {} } }),
    ],
    ["IconButton", h(IconButton, { icon: "edit", label: "Edit" })],
    ["the legacy Button", h(LegacyButton, null, "Save")],
    ["Switch", h(Switch, { checked: false, onChange: () => {}, label: "Enable" })],
    ["FilterChip", h(FilterChip, { label: "Status", picker: true })],
    ["LinkBelow", h(LinkBelow, { href: "/dashboard/providers" }, "Back to Providers")],
    ["a bare button", h("button", null, "Request headers")],
    ["a text field", h(Input, { "aria-label": "Name" })],
    ["Select", planSelect],
  ])("reports an overlap between two of %s", (_, element) => {
    document.body.innerHTML = renderToStaticMarkup(element).repeat(2);
    for (const control of document.querySelectorAll("a, button, input, select"))
      box(control, rect(100, 100, 48, 48));

    expect(runPageChecks({ minTap: 40 })).toEqual([
      expect.objectContaining({ check: "tap-overlap", extra: "share 48x48" }),
    ]);
  });

  it("names both fields by their labels where tap sizes aren't checked", () => {
    document.body.innerHTML = renderToStaticMarkup(
      h(
        "div",
        null,
        h(Field, { label: "Name" }, h(Input)),
        h(Field, { label: "Plan" }, planSelect),
      ),
    );
    for (const control of document.querySelectorAll("button, input, select"))
      box(control, rect(100, 100, 200, 48));

    expect(runPageChecks()).toEqual([
      {
        check: "tap-overlap",
        detail: 'input "Name" and button "Plan"',
        extra: "share 200x48",
      },
    ]);
  });

  it.each([
    ["a Select", planSelect],
    ["a field in its label", h(Field, { label: "Name" }, h(Input))],
    ["a Checkbox in its label", h(Checkbox, { checked: true, onChange: () => {}, label: "On" })],
  ])("never reports %s against its own parts", (_, element) => {
    document.body.innerHTML = renderToStaticMarkup(element);
    for (const part of document.querySelectorAll("*")) box(part, rect(100, 100, 200, 48));

    expect(runPageChecks()).toEqual([]);
  });

  it("reports an overlap further down a scrolling page", () => {
    const page = box(document.createElement("main"), rect(0, 0, 300, 90), { overflowY: "auto" });
    document.body.append(page);
    control("Edit", 100, { parent: page });
    control("Delete", 142, { parent: page });

    expect(runPageChecks()).toEqual([
      expect.objectContaining({ detail: 'button "Edit" and button "Delete"' }),
    ]);
  });

  it("compares the lines of a wrapped link, not the box around them", () => {
    const [wrapped, next] = ["Terms", "Privacy"].map((name) => {
      const link = document.createElement("a");
      link.href = "/legal";
      link.textContent = name;
      document.body.append(link);
      return link;
    });
    box(wrapped, rect(0, 0, 300, 40), { display: "inline" });
    wrapped.getClientRects = () => [rect(200, 0, 100, 20), rect(0, 20, 80, 20)];
    box(next, rect(90, 20, 60, 20), { display: "inline" });
    next.getClientRects = () => [rect(90, 20, 60, 20)];

    expect(runPageChecks()).toEqual([]);
  });

  it.each([
    ["a taller image inside it", { display: "inline-block", position: "static" }],
    ["a hit area over it", { position: "absolute" }],
  ])("compares an inline link by %s, not only by its line", (_, partStyle) => {
    document.body.innerHTML = '<a href="/card">Card<span></span></a><a href="/next">Next</a>';
    const [card, next] = document.querySelectorAll("a");
    const line = rect(0, 30, 200, 18);
    box(card, line, { display: "inline" });
    card.getClientRects = () => [line];
    const part = box(card.querySelector("span"), rect(0, 0, 200, 80), partStyle);
    part.getClientRects = () => [rect(0, 0, 200, 80)];
    box(next, rect(0, 60, 100, 40));

    expect(runPageChecks()).toEqual([
      { check: "tap-overlap", detail: 'a "Card" and a "Next"', extra: "share 100x20" },
    ]);
  });

  it.each(["_r_1_", "_R_1_"])("names a field by its label, not by its generated id %s", (id) => {
    document.body.innerHTML = `<label for="${id}">Name</label><input id="${id}">`;
    box(document.querySelector("input"), rect(0, 0, 200, 20));

    expect(runPageChecks({ minTap: 40 })).toEqual([
      { check: "tap", detail: 'input "Name"', extra: "200x20" },
    ]);
  });

  it("allows a control scrolled out of sight or below a fixed layer", () => {
    const scroller = box(document.createElement("div"), rect(0, 0, 300, 90), {
      overflowY: "auto",
    });
    const layer = box(document.createElement("div"), rect(0, 100, 300, 60), { position: "fixed" });
    document.body.append(scroller, layer);
    control("On the page", 100);
    control("Scrolled away", 100, { parent: scroller });
    control("On the layer", 100, { parent: layer });

    expect(runPageChecks({ minTap: 40 })).toEqual([]);
  });
});
