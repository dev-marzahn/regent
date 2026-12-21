// @vitest-environment happy-dom
import { createElement as h, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { Switch } = await import("@/ui/Switch");
const { Checkbox } = await import("@/ui/Checkbox");
const { FilterChip } = await import("@/ui/Filter");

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
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function render(node) {
  await act(async () => root.render(node));
}

describe("Switch", () => {
  it("toggles on click, stops row propagation, and updates aria-checked", async () => {
    const onChange = vi.fn();
    const onRowClick = vi.fn();
    await render(
      h(
        "div",
        { onClick: onRowClick },
        h(Switch, { checked: false, onChange, label: "Auto-failover" }),
      ),
    );
    const btn = container.querySelector('button[role="switch"]');
    expect(btn.getAttribute("aria-checked")).toBe("false");
    expect(btn.getAttribute("aria-label")).toBe("Auto-failover");

    await act(async () => btn.click());
    expect(onChange).toHaveBeenCalledWith(true);
    expect(onRowClick).not.toHaveBeenCalled();

    await render(
      h(
        "div",
        { onClick: onRowClick },
        h(Switch, { checked: true, onChange, label: "Auto-failover" }),
      ),
    );
    expect(btn.getAttribute("aria-checked")).toBe("true");
  });

  it("ignores clicks and key activation when disabled or aria-disabled", async () => {
    const onChange = vi.fn();
    await render(h(Switch, { checked: true, disabled: true, onChange, label: "Locked" }));
    const btn = container.querySelector('button[role="switch"]');
    expect(btn.disabled).toBe(true);
    await act(async () => btn.click());
    expect(onChange).not.toHaveBeenCalled();

    await render(h(Switch, { checked: false, onChange, label: "Inert" }));
    btn.setAttribute("aria-disabled", "true");
    await act(async () => {
      btn.click();
      btn.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter", bubbles: true }));
    });
    expect(onChange).not.toHaveBeenCalled();
  });
});

describe("Checkbox", () => {
  it("supports off, mixed, invalid, and disabled states without redundant aria-checked", async () => {
    await render(h(Checkbox, { label: "Select all", checked: false, onChange: () => {} }));
    const label = container.querySelector("label");
    const input = label.querySelector('input[type="checkbox"]');
    const icon = label.querySelector(".material-symbols-outlined");

    expect(label.classList.contains("ui-control")).toBe(false);
    expect(icon.textContent).toBe("check");
    expect(input.indeterminate).toBe(false);
    expect(input.getAttribute("aria-checked")).toBeNull();

    await render(
      h(Checkbox, { label: "Select all", checked: false, indeterminate: true, onChange: () => {} }),
    );
    expect(input.indeterminate).toBe(true);
    expect(input.getAttribute("aria-checked")).toBeNull();
    expect(icon.textContent).toBe("remove");

    await render(
      h(Checkbox, { label: "Agree", checked: false, invalid: true, onChange: () => {} }),
    );
    expect(input.getAttribute("aria-invalid")).toBe("true");

    await render(
      h(Checkbox, { label: "Read-only", disabled: true, checked: true, onChange: () => {} }),
    );
    expect(input.disabled).toBe(true);
  });

  it("guards inert clicks and key activation on standalone checkboxes", async () => {
    const onClick = vi.fn();
    await render(h(Checkbox, { "aria-label": "Row", onClick }));
    const input = container.querySelector('input[type="checkbox"]');
    input.setAttribute("aria-disabled", "true");
    await act(async () => {
      input.click();
      input.dispatchEvent(new KeyboardEvent("keydown", { key: " ", bubbles: true }));
    });
    expect(onClick).not.toHaveBeenCalled();
  });
});

describe("FilterChip", () => {
  it("supports toggle, clearable, and picker modes with correct ARIA and callbacks", async () => {
    const onClick = vi.fn();
    await render(h(FilterChip, { label: "Errors", icon: "error", selected: false, onClick }));
    const chip = container.querySelector("button");
    expect(chip.getAttribute("aria-pressed")).toBe("false");
    await act(async () => chip.click());
    expect(onClick).toHaveBeenCalledTimes(1);

    await render(h(FilterChip, { label: "Errors", icon: "error", selected: true, onClick }));
    expect(chip.getAttribute("aria-pressed")).toBe("true");

    const onClear = vi.fn();
    await render(h(FilterChip, { label: "Model", value: "gpt-4o", mono: true, onClear }));
    expect(chip.getAttribute("title")).toBe("Stop filtering by model");
    expect(chip.getAttribute("aria-pressed")).toBeNull();
    await act(async () => chip.click());
    expect(onClear).toHaveBeenCalledTimes(1);

    await render(h(FilterChip, { label: "Provider", picker: true, expanded: false, onClick }));
    expect(chip.getAttribute("aria-haspopup")).toBe("listbox");
    expect(chip.getAttribute("aria-expanded")).toBe("false");
    expect(chip.querySelector(".material-symbols-outlined").textContent).toBe("expand_more");

    await render(
      h(FilterChip, { label: "Provider", value: "OpenAI", picker: true, expanded: true, onClick }),
    );
    expect(chip.getAttribute("aria-expanded")).toBe("true");
  });
});
