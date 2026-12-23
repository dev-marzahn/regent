// @vitest-environment happy-dom
import React, { act, createRef, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { AddButton, BackButton } from "@/ui/Button";
import { Dialog } from "@/ui/Dialog";
import { Kbd, SearchInput } from "@/ui/Field";
import { Segmented } from "@/ui/Segmented";
import { useListKeyboard } from "@/ui/useListKeyboard";

const h = React.createElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
});

const render = (el) => act(async () => root.render(el));
const press = (target, key) =>
  act(async () =>
    target.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true })),
  );
const search = () => document.querySelector("input");

function Search(props) {
  const [value, setValue] = useState("claude");
  return h(SearchInput, {
    placeholder: "Search providers",
    value,
    onChange: (e) => setValue(e.target.value),
    ...props,
  });
}

function Workbench({ onSelect, searchRef }) {
  useListKeyboard({ order: ["a"], selected: "a", onSelect, searchRef });
  return h(Search, { ref: searchRef, shortcut: "/" });
}

describe("SearchInput", () => {
  it("clears on the first Escape and blurs on the second, leaving the workbench selection alone", async () => {
    const onSelect = vi.fn();
    await render(h(Workbench, { onSelect, searchRef: createRef() }));

    await press(document.body, "/");
    expect(document.activeElement).toBe(search());

    await press(search(), "Escape");
    expect(search().value).toBe("");
    expect(document.activeElement).toBe(search());

    await press(search(), "Escape");
    expect(document.activeElement).not.toBe(search());
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("empties the value and keeps focus when Clear is pressed", async () => {
    await render(h(Search));
    await act(async () => host.querySelector('[aria-label="Clear search"]').click());
    expect(search().value).toBe("");
    expect(document.activeElement).toBe(search());
  });

  it("clears on Escape before an open dialog closes on it", async () => {
    const onClose = vi.fn();
    await render(h(Dialog, { open: true, title: "Models", onClose }, h(Search)));
    await press(search(), "Escape");
    expect(search().value).toBe("");
    expect(onClose).not.toHaveBeenCalled();
    await press(search(), "Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("is named by its placeholder, and shows and announces a shortcut only when it has one", async () => {
    await render(h(Search));
    expect(search().getAttribute("aria-label")).toBe("Search providers");
    expect(search().hasAttribute("aria-keyshortcuts")).toBe(false);
    expect(host.querySelector("kbd")).toBeNull();

    await render(h(Search, { shortcut: "/" }));
    expect(search().getAttribute("aria-keyshortcuts")).toBe("/");
    expect(host.querySelector("kbd").textContent).toBe("/");
  });
});

describe("Kbd", () => {
  it("draws one cap per key and speaks a modifier's name instead of its symbol", async () => {
    const caps = async (keys) => {
      await render(h(Kbd, null, keys));
      return [...host.querySelectorAll("kbd")].map((cap) =>
        [...cap.children]
          .filter((el) => !el.hasAttribute("aria-hidden"))
          .map((el) => el.textContent)
          .join(""),
      );
    };
    expect(await caps("↑↓")).toEqual(["↑", "↓"]);
    expect(await caps("esc")).toEqual(["esc"]);
    expect(await caps("⌃⇧K")).toEqual(["Control", "Shift", "K"]);
  });
});

describe("AddButton, BackButton and Segmented", () => {
  it("puts the icon before the label and names the destination with or without it on screen", async () => {
    await render(
      h(
        "div",
        null,
        h(AddButton, null, "Add proxy pool"),
        h(BackButton, { destination: "All providers" }),
        h(BackButton, { destination: "All providers", iconOnly: true }),
      ),
    );
    const [add, back, arrow] = host.querySelectorAll("button");
    expect(add.textContent).toBe("addAdd proxy pool");
    expect(back.textContent).toBe("arrow_backAll providers");
    expect(arrow.textContent).toBe("arrow_back");
    for (const button of [back, arrow]) {
      expect(button.getAttribute("aria-label")).toBe("Back to All providers");
    }
  });

  it("reports the chosen segment", async () => {
    const onChange = vi.fn();
    const options = [
      { value: "all", label: "All" },
      { value: "errors", label: "Errors" },
    ];
    await render(h(Segmented, { label: "Show", value: "all", onChange, options }));
    await act(async () => host.querySelectorAll('[role="radio"]')[1].click());
    expect(onChange).toHaveBeenCalledWith("errors");
  });

  it("chooses with the arrow keys, Home and End, without moving the workbench list", async () => {
    const onSelect = vi.fn();
    const options = ["all", "live", "errors"].map((value) => ({ value, label: value }));
    function Scopes() {
      const [scope, setScope] = useState("all");
      useListKeyboard({ order: ["a", "b"], selected: "a", onSelect });
      return h(Segmented, { label: "Scope", value: scope, onChange: setScope, options });
    }
    await render(h(Scopes));
    const segments = [...host.querySelectorAll('[role="radio"]')];
    const chosen = () => host.querySelector('[aria-checked="true"]').textContent;
    segments[0].focus();
    for (const [key, expected] of [
      ["ArrowRight", "live"],
      ["ArrowDown", "errors"],
      ["ArrowRight", "all"],
      ["ArrowLeft", "errors"],
      ["ArrowUp", "live"],
      ["End", "errors"],
      ["Home", "all"],
    ]) {
      await press(document.activeElement, key);
      expect(chosen(), key).toBe(expected);
      expect(document.activeElement.textContent, key).toBe(expected);
      expect(segments.filter((segment) => segment.tabIndex === 0)).toEqual([
        document.activeElement,
      ]);
    }
    expect(onSelect).not.toHaveBeenCalled();
  });

  it("follows the screen with ← and → in a right-to-left page", async () => {
    host.style.direction = "rtl";
    const onChange = vi.fn();
    const options = ["day", "week", "month"].map((value) => ({ value, label: value }));
    await render(h(Segmented, { label: "Period", value: "week", onChange, options }));
    const chosen = host.querySelector('[aria-checked="true"]');
    await press(chosen, "ArrowLeft");
    await press(chosen, "ArrowRight");
    expect(onChange.mock.calls).toEqual([["month"], ["day"]]);
  });

  it("keeps one Tab stop when no segment is chosen", async () => {
    const options = ["a", "b"].map((value) => ({ value, label: value }));
    await render(h(Segmented, { label: "Level", value: "other", onChange: () => {}, options }));
    const stops = [...host.querySelectorAll('[role="radio"]')].map((segment) => segment.tabIndex);
    expect(stops).toEqual([0, -1]);
  });
});
