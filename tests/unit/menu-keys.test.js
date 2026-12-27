// @vitest-environment happy-dom
import React, { act, createRef, useEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";
import { Button } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { MenuItem, Popover } from "@/ui/Popover";
import { useListKeyboard } from "@/ui/useListKeyboard";
import { useOverlay } from "@/ui/useOverlay";
import { pressTab } from "./helpers/browserTab.js";

const h = React.createElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

const standingPanel = createRef();
let root;

function Menu({ name = "Menu", busy = false }) {
  const [open, setOpen] = useState(false);
  const [ref] = useState(createRef);
  return h(
    React.Fragment,
    null,
    h(Button, { ref, loading: busy, "aria-label": name, onClick: () => setOpen(!open) }, name),
    h(
      Popover,
      { open, onClose: () => setOpen(false), anchorRef: ref },
      h(MenuItem, null, "Rename"),
      h(MenuItem, null, "Copy"),
      h(MenuItem, null, "Delete"),
    ),
  );
}

function Workbench({ children }) {
  const [selected, setSelected] = useState("one");
  useListKeyboard({ order: ["zero", "one", "two"], selected, onSelect: setSelected });
  return h(React.Fragment, null, h("output", null, selected), children);
}

function StandingPanel({ children }) {
  const [open, setOpen] = useState(true);
  return open && h(StandingSurface, { onClose: () => setOpen(false) }, children);
}

function StandingSurface({ onClose, children }) {
  useOverlay(standingPanel, onClose, undefined, "leaves it open");
  useEffect(() => standingPanel.current.focus(), []);
  return h(
    "section",
    { ref: standingPanel, tabIndex: -1 },
    h("button", null, "Next request"),
    children,
  );
}

function DialogThatRemovesItsTrigger() {
  const [stage, setStage] = useState("closed");
  return h(
    React.Fragment,
    null,
    stage !== "done" && h("button", { onClick: () => setStage("open") }, "Remove"),
    h(Dialog, { open: stage === "open", onClose: () => setStage("done"), title: "Remove" }),
  );
}

async function render(node) {
  document.body.style.visibility = "visible";
  const host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () => root.render(node));
}

const button = (name) =>
  [...document.querySelectorAll("button")].find(
    (el) => (el.getAttribute("aria-label") ?? el.textContent) === name,
  );
const press = async (key, options = {}) => {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true, ...options });
  await act(async () => document.activeElement.dispatchEvent(event));
  return event;
};
const pressOn = (name, key, options) => {
  button(name).focus();
  return press(key, options);
};
const menuIsOpen = () => document.querySelector("[role=menu]") !== null;
const focused = () => document.activeElement.textContent;
const openByPress = async (name) => {
  await act(async () => button(name).click());
  expect(focused()).toBe("Rename");
};

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
});

describe("the arrow keys on a menu's trigger", () => {
  it.each([
    ["ArrowDown", "Rename"],
    ["ArrowUp", "Delete"],
  ])("%s opens the menu on %s and leaves the workbench's selection", async (key, row) => {
    await render(h(Workbench, null, h(Menu)));
    const event = await pressOn("Menu", key);
    expect(focused()).toBe(row);
    expect(event.defaultPrevented).toBe(true);
    expect(document.querySelector("output").textContent).toBe("one");
  });

  it("enter a menu that is already open instead of closing it", async () => {
    await render(h(Menu));
    await pressOn("Menu", "ArrowDown");
    await pressOn("Menu", "ArrowUp");
    expect(focused()).toBe("Delete");
  });

  it("do nothing on a busy trigger", async () => {
    await render(h(Workbench, null, h(Menu, { busy: true })));
    await pressOn("Menu", "ArrowDown");
    expect(menuIsOpen()).toBe(false);
    expect(document.querySelector("output").textContent).toBe("one");
  });
});

describe("Tab in an open menu", () => {
  it.each([false, true])(
    "closes it and lets the browser move on from the trigger (Shift: %s)",
    async (shiftKey) => {
      await render(h(Menu));
      await openByPress("Menu");
      const event = await press("Tab", { shiftKey });
      expect(menuIsOpen()).toBe(false);
      expect(document.activeElement).toBe(button("Menu"));
      expect(event.defaultPrevented).toBe(false);
    },
  );

  it.each([
    ["Last menu", false, "First menu"],
    ["First menu", true, "Last menu"],
  ])("wraps inside the dialog from %s (Shift: %s)", async (trigger, shiftKey, target) => {
    await render(
      h(
        Dialog,
        { open: true, onClose: () => {}, title: "Edit", dismissible: false },
        h(Menu, { name: "First menu" }),
        h(Menu, { name: "Last menu" }),
      ),
    );
    await openByPress(trigger);
    await pressTab({ shiftKey });
    expect(menuIsOpen()).toBe(false);
    expect(document.activeElement).toBe(button(target));
  });
});

describe("a surface Tab may leave", () => {
  it("stays open on Tab and closes on Escape", async () => {
    await render(h(StandingPanel));
    button("Next request").focus();
    const event = await press("Tab");
    expect(event.defaultPrevented).toBe(false);
    expect(button("Next request")).toBeDefined();
    await press("Escape");
    expect(button("Next request")).toBeUndefined();
  });

  it("lets a menu on the page behind it take focus back", async () => {
    await render(h(React.Fragment, null, h(Menu), h(StandingPanel)));
    await pressOn("Menu", "ArrowDown");
    await press("Escape");
    expect(document.activeElement).toBe(button("Menu"));
  });

  it("lets a press on the page close a menu and still act", async () => {
    const onPick = vi.fn();
    const page = h("button", { onClick: onPick }, "Pick another");
    await render(h(React.Fragment, null, h(Menu), page, h(StandingPanel)));
    await openByPress("Menu");
    const mouseDown = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await act(async () => button("Pick another").dispatchEvent(mouseDown));
    await act(async () => button("Pick another").click());
    expect(menuIsOpen()).toBe(false);
    expect(onPick).toHaveBeenCalledTimes(1);
  });

  it("gets focus when a dialog above it closes and the dialog's trigger is gone", async () => {
    await render(h(StandingPanel, null, h(DialogThatRemovesItsTrigger)));
    button("Remove").focus();
    await act(async () => button("Remove").click());
    expect(document.querySelector("[role=dialog]").contains(document.activeElement)).toBe(true);
    await press("Escape");
    expect(button("Remove")).toBeUndefined();
    expect(document.activeElement).toBe(standingPanel.current);
  });
});
