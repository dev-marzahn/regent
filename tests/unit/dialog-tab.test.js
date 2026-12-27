// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it } from "vite-plus/test";
import { ConfirmDialog, Dialog } from "@/ui/Dialog";
import { Input } from "@/ui/Field";
import { Select } from "@/ui/Select";
import { pressTab, SAFARI_SKIPS } from "./helpers/browserTab.js";

const h = React.createElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const noop = () => {};
const field = (name) => h(Input, { "aria-label": name, defaultValue: "" });
const dialog = (...children) =>
  h(Dialog, { open: true, onClose: noop, title: "Edit" }, ...children);
const FIELDS_AMONG_BUTTONS = dialog(
  h(
    Select,
    { "aria-label": "Platform", value: "a", onChange: noop },
    h("option", { value: "a" }, "A"),
    h("option", { value: "b" }, "B"),
  ),
  h("button", { "aria-label": "Help" }),
  field("Token"),
  h("button", { "aria-label": "Save" }),
);
const ONE_FIELD = dialog(field("Name"));
const confirmDialog = (message) =>
  h(ConfirmDialog, { open: true, onClose: noop, onConfirm: noop, title: "Delete", message });
const ONLY_BUTTONS = confirmDialog("Delete it?");
const INERT_BUTTON = h("span", { inert: true }, h("button", { "aria-label": "Folded away" }));

let root;

async function renderOverPage(node) {
  document.body.style.visibility = "visible";
  const page = h(React.Fragment, null, h("input"), node, h("input"));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(page));
  document.body.append(document.createElement("input"));
}

const nameOf = (el) => el.getAttribute("aria-label") ?? el.textContent;
const focused = () => nameOf(document.activeElement);
const focusOn = (name) =>
  [...document.querySelectorAll("[role$=dialog] :is(button,input)")]
    .find((el) => nameOf(el) === name)
    .focus();
const walk = async (presses, options) => {
  const stops = [];
  for (let press = 0; press < presses; press++) {
    await pressTab(options);
    stops.push(focused());
  }
  return stops;
};

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
});

describe("Tab in a dialog", () => {
  it.each([
    ["skips buttons", false, SAFARI_SKIPS, ["Token", "Platform", "Token"]],
    ["skips buttons", true, SAFARI_SKIPS, ["Token", "Platform", "Token"]],
    ["stops at buttons", false, undefined, ["Help", "Token", "Save", "Close", "Platform"]],
    ["stops at buttons", true, undefined, ["Close", "Save", "Token", "Help", "Platform"]],
  ])("goes round it when the browser %s (Shift: %s)", async (_browser, shiftKey, skips, stops) => {
    await renderOverPage(FIELDS_AMONG_BUTTONS);
    focusOn("Platform");
    const before = document.body.innerHTML;
    expect(await walk(stops.length, { shiftKey, skips })).toEqual(stops);
    expect(document.body.innerHTML).toBe(before);
  });

  it.each([
    ["a single field", ONE_FIELD, "Name"],
    ["only buttons", ONLY_BUTTONS, "Cancel"],
    ["only buttons", ONLY_BUTTONS, "Confirm"],
  ])("stays put when the browser finds no other stop: %s", async (_content, node, name) => {
    await renderOverPage(node);
    focusOn(name);
    expect(await walk(1, { skips: SAFARI_SKIPS })).toEqual([name]);
    expect(await walk(1, { skips: SAFARI_SKIPS, shiftKey: true })).toEqual([name]);
  });

  it("closes an open menu and goes round when the browser skips buttons", async () => {
    await renderOverPage(FIELDS_AMONG_BUTTONS);
    focusOn("Platform");
    await act(async () => document.activeElement.click());
    expect(document.querySelector("[role=listbox]")).not.toBeNull();
    await pressTab({ shiftKey: true, skips: SAFARI_SKIPS });
    expect(document.querySelector("[role=listbox]")).toBeNull();
    expect(focused()).toBe("Token");
  });

  it.each([
    ["last", true, dialog(field("Name"), INERT_BUTTON), "Close", ["Name", "Close"]],
    ["first", false, confirmDialog(INERT_BUTTON), "Confirm", ["Cancel", "Confirm"]],
  ])(
    "passes over an inert control that comes %s (Shift: %s)",
    async (_place, shiftKey, node, from, stops) => {
      await renderOverPage(node);
      await act(async () => focusOn(from));
      expect(await walk(stops.length, { shiftKey })).toEqual(stops);
    },
  );

  it("keeps the focus when the browser doesn't move it", async () => {
    await renderOverPage(FIELDS_AMONG_BUTTONS);
    focusOn("Save");
    await pressTab({ browserMoves: false });
    expect(focused()).toBe("Save");
  });
});
