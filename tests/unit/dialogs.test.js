// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";
import { ConfirmDialog, Dialog } from "@/ui/Dialog";
import { useListKeyboard } from "@/ui/useListKeyboard";

const h = React.createElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let root;
const onClose = vi.fn();
const onConfirm = vi.fn();

const modal = () => document.querySelector("[aria-modal=true]");
const button = (name) =>
  [...modal().querySelectorAll("button")].find(
    (el) => el.getAttribute("aria-label") === name || el.textContent.startsWith(name),
  );
const click = (el) => act(async () => el.click());
const press = (target, key) =>
  act(async () =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
  );
const pressEscape = () => press(document.activeElement, "Escape");
const pressScrim = () => click(modal().parentElement.firstElementChild);

beforeEach(() => {
  vi.clearAllMocks();
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

const confirm = (loading) =>
  act(async () =>
    root.render(
      h(ConfirmDialog, {
        open: true,
        onClose,
        onConfirm,
        title: "Delete it?",
        message: "Gone for good.",
        confirmText: "Delete",
        loading,
      }),
    ),
  );

it("a confirm dialog closes from Cancel, Escape and the scrim until its request runs", async () => {
  await confirm(false);
  expect(button("Close")).toBeUndefined();
  await click(button("Cancel"));
  await pressEscape();
  await pressScrim();
  expect(onClose).toHaveBeenCalledTimes(3);

  await click(button("Delete"));
  await confirm(true);
  await click(button("Cancel"));
  await pressEscape();
  await pressScrim();
  await click(button("Delete"));
  expect(onClose).toHaveBeenCalledTimes(3);
  expect(onConfirm).toHaveBeenCalledTimes(1);
});

it.each([
  ["dialog", Dialog, { description: "Gone for good." }],
  ["alertdialog", ConfirmDialog, { message: "Gone for good.", onConfirm }],
])(
  "is announced as %s with its title and text, and the workbench keys rest behind it",
  async (role, Overlay, text) => {
    const onSelect = vi.fn();
    function Workbench({ open }) {
      useListKeyboard({ order: ["a", "b"], selected: "a", onSelect });
      return h(Overlay, { open, onClose, title: "Delete it?", ...text });
    }
    await act(async () => root.render(h(Workbench, { open: true })));
    const textOf = (attribute) =>
      document.getElementById(modal().getAttribute(attribute)).textContent;
    expect(modal().getAttribute("role")).toBe(role);
    expect(textOf("aria-labelledby")).toBe("Delete it?");
    expect(textOf("aria-describedby")).toBe("Gone for good.");
    await press(document.body, "j");
    expect(onSelect).not.toHaveBeenCalled();

    await act(async () => root.render(h(Workbench, { open: false })));
    await press(document.body, "j");
    expect(onSelect).toHaveBeenCalledWith("b");
  },
);

it("a dialog that can't be dismissed closes only from its own action", async () => {
  await act(async () =>
    root.render(
      h(Dialog, {
        open: true,
        onClose,
        dismissible: false,
        title: "Your new key",
        footer: h("button", { onClick: onClose }, "I've saved it"),
      }),
    ),
  );
  await click(button("Close"));
  await pressEscape();
  await pressScrim();
  expect(onClose).not.toHaveBeenCalled();
  await click(button("I've saved it"));
  expect(onClose).toHaveBeenCalledTimes(1);
});
