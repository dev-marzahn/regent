// @vitest-environment happy-dom
import { createElement as h, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { guardActivation, guardKeyActivation } = await import("@/ui/activation");

let container;
let root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

async function renderSubmitButton({ busy, disabled } = {}) {
  const onActivate = vi.fn();
  const onSubmit = vi.fn((event) => event.preventDefault());
  const onRowClick = vi.fn();
  await act(async () =>
    root.render(
      h(
        "div",
        { onClick: onRowClick },
        h(
          "form",
          { onSubmit },
          h(
            "button",
            {
              type: "submit",
              "aria-busy": busy,
              "aria-disabled": disabled,
              onClick: guardActivation(onActivate),
            },
            "Save",
          ),
        ),
      ),
    ),
  );
  await act(async () => container.querySelector("button").click());
  return { onActivate, onSubmit, onRowClick };
}

async function renderRoleButton({ busy, disabled } = {}) {
  const onKeyDown = vi.fn();
  const onParentKeyDown = vi.fn();
  const onMouseDown = vi.fn();
  await act(async () =>
    root.render(
      h(
        "div",
        { onKeyDown: onParentKeyDown },
        h(
          "span",
          {
            role: "button",
            tabIndex: 0,
            "aria-busy": busy,
            "aria-disabled": disabled,
            onKeyDown: guardKeyActivation(onKeyDown),
            onMouseDown: guardActivation(onMouseDown),
          },
          "Save",
        ),
      ),
    ),
  );
  const control = container.querySelector('[role="button"]');
  return { control, onKeyDown, onParentKeyDown, onMouseDown };
}

describe("guardActivation", () => {
  it.each([
    ["busy", { busy: "true", disabled: "true" }],
    ["busy without aria-disabled", { busy: "true" }],
    ["aria-disabled", { disabled: "true" }],
  ])("a focusable %s control ignores a repeat activation", async (_name, state) => {
    const { onActivate, onSubmit, onRowClick } = await renderSubmitButton(state);
    expect(onActivate).not.toHaveBeenCalled();
    expect(onSubmit).not.toHaveBeenCalled();
    expect(onRowClick).not.toHaveBeenCalled();
  });

  it("an enabled control activates once and keeps its default action", async () => {
    const { onActivate, onSubmit, onRowClick } = await renderSubmitButton({ busy: "false" });
    expect(onActivate).toHaveBeenCalledTimes(1);
    expect(onSubmit).toHaveBeenCalledTimes(1);
    expect(onRowClick).toHaveBeenCalledTimes(1);
  });

  it("blocks mousedown activation on an inert control and allows it when enabled", async () => {
    const inert = await renderRoleButton({ busy: "true" });
    const inertEvent = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await act(async () => inert.control.dispatchEvent(inertEvent));
    expect(inert.onMouseDown).not.toHaveBeenCalled();
    expect(inertEvent.defaultPrevented).toBe(true);

    const enabled = await renderRoleButton({ busy: "false" });
    const enabledEvent = new MouseEvent("mousedown", { bubbles: true, cancelable: true });
    await act(async () => enabled.control.dispatchEvent(enabledEvent));
    expect(enabled.onMouseDown).toHaveBeenCalledTimes(1);
    expect(enabledEvent.defaultPrevented).toBe(false);
  });
});

describe("guardKeyActivation", () => {
  it.each([
    ["busy", "Enter", { busy: "true" }],
    ["busy", " ", { busy: "true" }],
    ["aria-disabled", "Enter", { disabled: "true" }],
    ["aria-disabled", " ", { disabled: "true" }],
  ])("a focusable %s control ignores %j on keydown", async (_name, key, state) => {
    const { control, onKeyDown, onParentKeyDown } = await renderRoleButton(state);
    const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
    await act(async () => control.dispatchEvent(event));
    expect(onKeyDown).not.toHaveBeenCalled();
    expect(onParentKeyDown).not.toHaveBeenCalled();
    expect(event.defaultPrevented).toBe(true);
  });

  it("a focusable inert control still allows Tab navigation", async () => {
    const { control, onKeyDown, onParentKeyDown } = await renderRoleButton({ busy: "true" });
    const event = new KeyboardEvent("keydown", { key: "Tab", bubbles: true, cancelable: true });
    await act(async () => control.dispatchEvent(event));
    expect(onKeyDown).toHaveBeenCalledTimes(1);
    expect(onParentKeyDown).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(false);
  });

  it("an enabled control forwards Enter and Space to onKeyDown", async () => {
    const { control, onKeyDown } = await renderRoleButton({ busy: "false" });
    await act(async () =>
      control.dispatchEvent(
        new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true }),
      ),
    );
    await act(async () =>
      control.dispatchEvent(
        new KeyboardEvent("keydown", { key: " ", bubbles: true, cancelable: true }),
      ),
    );
    expect(onKeyDown).toHaveBeenCalledTimes(2);
  });
});
