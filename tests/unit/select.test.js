// @vitest-environment happy-dom
import React, { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Dialog } from "@/ui/Dialog";
import { Field } from "@/ui/Field";
import { Select } from "@/ui/Select";
import { useListKeyboard } from "@/ui/useListKeyboard";

const h = React.createElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const REGIONS = [
  h("option", { key: "eu", value: "eu" }, "Europe"),
  h("option", { key: "us", value: "us", disabled: true }, "United States"),
  h(
    React.Fragment,
    { key: "more" },
    h("option", { value: "ap" }, "Asia Pacific"),
    h("option", { value: "an" }, "Antarctica"),
  ),
  h(
    "optgroup",
    { key: "africa", label: "Africa" },
    h("option", { value: "ng" }, "Nigeria"),
    h("option", { value: "nz" }, "New Zanzibar"),
  ),
  h(
    "optgroup",
    { key: "closed", label: "Closed", disabled: true },
    h("option", { value: "old" }, "Old region"),
  ),
];

let root;
let picked;

function Region({ first = "eu", children = REGIONS, ...props }) {
  const [value, setValue] = useState(first);
  const onChange = (event) => {
    picked(event.target.value);
    setValue(event.target.value);
  };
  return h(
    Field,
    { label: "Region", hint: "Where it runs" },
    h(Select, { value, onChange, ...props }, children),
  );
}

function Workbench({ children }) {
  const [selected, setSelected] = useState("one");
  useListKeyboard({ order: ["zero", "one", "two"], selected, onSelect: setSelected });
  return h(React.Fragment, null, h("output", null, selected), children);
}

const render = async (node) => {
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(node));
};
const field = () => document.querySelector("[role=combobox]");
const menu = () => document.querySelector("[role=listbox]");
const rows = () => [...document.querySelectorAll("[role=option]")];
const row = (value) => rows().find((option) => option.dataset.value === value);
const highlighted = () =>
  document.getElementById(field().getAttribute("aria-activedescendant"))?.dataset.value;
const click = (element) => act(async () => element.click());
const press = async (...keys) => {
  for (const key of keys) {
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => document.activeElement.dispatchEvent(event));
  }
};

beforeEach(() => {
  picked = vi.fn();
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

describe("Select", () => {
  it.each(["Enter", " ", "ArrowDown", "ArrowUp"])(
    "%j opens the menu on the current option",
    async (key) => {
      await render(h(Region, { first: "ap" }));
      field().focus();
      await press(key);
      expect(highlighted()).toBe("ap");
      expect(row("ap").getAttribute("aria-selected")).toBe("true");
      expect(field().getAttribute("aria-expanded")).toBe("true");
    },
  );

  it("opens on the first or last option that can be picked when nothing is chosen", async () => {
    await render(h(Region, { first: "", placeholder: "Choose a region" }));
    expect(field().textContent).toBe("Choose a region");
    field().focus();
    await press("ArrowDown");
    expect(highlighted()).toBe("eu");
    expect(rows().filter((option) => option.ariaSelected === "true")).toEqual([]);
    await press("Escape", "ArrowUp");
    expect(highlighted()).toBe("nz");
  });

  it("moves over disabled options, stops at the ends, and picks once", async () => {
    await render(h(Region));
    field().focus();
    await press("Enter", "ArrowUp");
    expect(highlighted()).toBe("eu");
    await press("ArrowDown");
    expect(highlighted()).toBe("ap");
    await press("End", "ArrowDown");
    expect(highlighted()).toBe("nz");
    await press("Home");
    expect(highlighted()).toBe("eu");
    await press("End", "Enter");
    expect(picked.mock.calls).toEqual([["nz"]]);
    expect(menu()).toBeNull();
    expect(field().textContent).toBe("New Zanzibar");
  });

  it("calls the page's onChange for no other reason than a new choice", async () => {
    await render(h(Region));
    await click(field());
    await click(row("us"));
    await click(row("old"));
    expect(menu()).not.toBeNull();
    await click(row("eu"));
    expect(menu()).toBeNull();
    await click(field());
    await press("ArrowDown", "Escape");
    expect(menu()).toBeNull();
    expect(picked).not.toHaveBeenCalled();
  });

  it.each([
    ["is removed", []],
    ["becomes disabled", [h("option", { key: "ap", value: "ap", disabled: true }, "Asia Pacific")]],
  ])("falls back to the current option when the highlighted one %s", async (_change, rest) => {
    const current = h("option", { key: "eu", value: "eu" }, "Europe");
    const pickable = h("option", { key: "ap", value: "ap" }, "Asia Pacific");
    await render(h(Region, null, [current, pickable]));
    field().focus();
    await press("Enter", "End");
    expect(highlighted()).toBe("ap");
    await act(async () => root.render(h(Region, null, [current, ...rest])));
    expect(highlighted()).toBe("eu");
    await press("Enter");
    expect(menu()).toBeNull();
    expect(picked).not.toHaveBeenCalled();
    expect(field().textContent).toBe("Europe");
  });

  it("finds an option by its letters, opening the menu first", async () => {
    await render(h(Region));
    field().focus();
    await press("n");
    expect(highlighted()).toBe("ng");
    await press("e", "w", " ", "z");
    expect(highlighted()).toBe("nz");
    expect(picked).not.toHaveBeenCalled();
  });

  it("steps through the options of a repeated letter and stays put without a match", async () => {
    await render(h(Region));
    field().focus();
    await press("a");
    expect(highlighted()).toBe("ap");
    await press("a");
    expect(highlighted()).toBe("an");
    await press("a");
    expect(highlighted()).toBe("ap");
    await press("x");
    expect(highlighted()).toBe("ap");
  });

  it("names its groups and its list for a screen reader, hint included", async () => {
    await render(h(Region, { required: true }));
    await click(field());
    const text = (element, attribute) =>
      document.getElementById(element.getAttribute(attribute)).textContent;
    expect(text(field(), "aria-labelledby")).toBe("Region");
    expect(text(field(), "aria-describedby")).toBe("Where it runs");
    expect(field().getAttribute("aria-required")).toBe("true");
    expect(field().getAttribute("aria-controls")).toBe(menu().id);
    expect(text(menu(), "aria-labelledby")).toBe("Region");
    expect(text(row("ng").parentElement, "aria-labelledby")).toBe("Africa");
  });

  it("closes only its menu on Escape in a dialog", async () => {
    const onClose = vi.fn();
    await render(h(Dialog, { open: true, onClose, title: "Edit" }, h(Region)));
    field().focus();
    await press("Enter", "Escape");
    expect(menu()).toBeNull();
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(field());
    await press("Escape");
    expect(onClose).toHaveBeenCalledOnce();
  });

  it.each([
    ["Loading options", { loading: true }],
    ["Nothing to choose yet", { children: [] }],
    ["Europe", { busy: true }],
  ])("says %j and stays closed", async (text, props) => {
    await render(h(Workbench, null, h(Region, props)));
    expect(field().textContent).toBe(text);
    await click(field());
    field().focus();
    await press("ArrowDown", "Enter", "j");
    expect(menu()).toBeNull();
    expect(document.querySelector("output").textContent).toBe("one");
  });

  it.each([
    ["saving a pick", { busy: true }, true],
    ["disabled while saving", { busy: true, disabled: true }, false],
    ["empty while saving", { busy: true, children: [] }, false],
    ["loading while saving", { busy: true, loading: true }, false],
    ["loading", { loading: true }, false],
    ["idle", {}, false],
  ])("when %s, %j, its box takes the busy look: %s", async (_state, props, looksBusy) => {
    await render(h(Region, props));
    expect(field().parentElement.matches(".ui-control[data-busy]")).toBe(looksBusy);
  });

  it("sends its value with a form and hands its select to a ref", async () => {
    const ref = React.createRef();
    await render(h("form", null, h(Region, { ref, name: "region", first: "ap" })));
    expect(new FormData(document.querySelector("form")).get("region")).toBe("ap");
    expect(ref.current.value).toBe("ap");
  });
});
