import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { Window } from "happy-dom";
import { runPageChecks } from "../../scripts/ui-smoke/page-checks.mjs";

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
});
