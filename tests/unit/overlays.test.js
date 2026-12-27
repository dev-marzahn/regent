// @vitest-environment happy-dom
import React, { act, createRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { Dialog } from "@/ui/Dialog";
import { MenuItem, Popover } from "@/ui/Popover";
import { pressTab } from "./helpers/browserTab.js";

const h = React.createElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const trigger = createRef();
let host;
let root;

function Demo() {
  const [first, setFirst] = useState(false);
  const [second, setSecond] = useState(false);
  const [menu, setMenu] = useState(false);
  return h(
    React.Fragment,
    null,
    h("button", { onClick: () => setFirst(true) }, "Open first"),
    h(
      Dialog,
      { open: first, onClose: () => setFirst(false), title: "First" },
      h("p", null, "Some words"),
      h("button", { ref: trigger, onClick: () => setMenu(!menu) }, "Menu"),
      !second && h("button", { onClick: () => setSecond(true) }, "Open and leave"),
      h("button", { onClick: () => setSecond(true) }, "Open second"),
    ),
    h(
      Popover,
      { open: menu, onClose: () => setMenu(false), anchorRef: trigger },
      h(MenuItem, null, "Rename"),
      h(MenuItem, null, "Copy"),
    ),
    h(Dialog, { open: second, onClose: () => setSecond(false), title: "Second" }),
  );
}

const button = (name) =>
  [...document.querySelectorAll("button")].find((el) => el.textContent === name);
const click = (name) =>
  act(async () => {
    button(name).focus();
    button(name).click();
  });
const press = (key, options = {}) =>
  act(async () =>
    document.activeElement.dispatchEvent(
      new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options }),
    ),
  );
const titles = () => [...document.querySelectorAll("[role=dialog] h2")].map((el) => el.textContent);
const focused = () => document.activeElement.textContent;

beforeEach(async () => {
  document.body.style.visibility = "visible";
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  await act(async () => root.render(h(Demo)));
  await click("Open first");
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
});

it("a dialog returns focus to its opener under React's StrictMode", async () => {
  await act(async () => root.render(h(React.StrictMode, null, h(Demo))));
  await click("Open first");
  await press("Escape");
  expect(titles()).toEqual([]);
  expect(document.activeElement).toBe(button("Open first"));
});

describe("a popover opened from a dialog", () => {
  beforeEach(() => click("Menu"));

  it("takes the arrow keys and leaves the dialog open on Escape", async () => {
    expect(focused()).toBe("Rename");
    await press("ArrowUp");
    expect(focused()).toBe("Copy");
    await press("Escape");
    expect(button("Rename")).toBeUndefined();
    expect(focused()).toBe("Menu");
    expect(titles()).toEqual(["First"]);
  });

  it.each(["p", "[aria-label=Close]"])(
    "closes on a press on %s in the dialog, which stays open, and keeps the trigger's focus",
    async (selector) => {
      const [mouseDown, ...rest] = ["mousedown", "mouseup", "click"].map(
        (type) => new MouseEvent(type, { bubbles: true, cancelable: true }),
      );
      const target = document.querySelector(selector);
      await act(async () => target.dispatchEvent(mouseDown));
      await act(async () => rest.forEach((event) => target.dispatchEvent(event)));
      expect(button("Rename")).toBeUndefined();
      expect(mouseDown.defaultPrevented).toBe(true);
      expect(focused()).toBe("Menu");
      expect(titles()).toEqual(["First"]);
    },
  );
});

describe("a dialog opened from another dialog", () => {
  it("returns focus to its opener, and the first dialog handles Tab and Escape again", async () => {
    await click("Open second");
    expect(titles()).toEqual(["First", "Second"]);
    await press("Escape");
    expect(titles()).toEqual(["First"]);
    expect(focused()).toBe("Open second");
    await pressTab();
    expect(document.activeElement.getAttribute("aria-label")).toBe("Close");
    await press("Escape");
    expect(titles()).toEqual([]);
    expect(focused()).toBe("Open first");
  });

  it("returns focus to the first dialog when its opener is gone", async () => {
    await click("Open and leave");
    expect(button("Open and leave")).toBeUndefined();
    await press("Escape");
    expect(document.activeElement).toBe(document.querySelector("[role=dialog]"));
  });
});
