// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Dialog } from "@/ui/Dialog";
import { Field, Input, Select, Textarea } from "@/ui/Field";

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
  host.remove();
  document.body.innerHTML = "";
});

const render = (el) => act(async () => root.render(el));

describe("Field, Input, Textarea", () => {
  it("keeps the hint outside the label, always sets a placeholder, and describes the input by the hint", async () => {
    await render(
      h(
        "div",
        null,
        h(
          Field,
          { label: "API key", hint: "Keep it secret" },
          h(Input, { defaultValue: "", placeholder: "sk-..." }),
        ),
        h(Field, { label: "Alias" }, h(Input, { defaultValue: "" })),
      ),
    );
    const [firstField, secondField] = [...host.querySelectorAll(".ui-field")];
    const labelEl = firstField.querySelector("label");
    const input = firstField.querySelector("input");
    const aliasInput = secondField.querySelector("input");

    expect(labelEl.contains(input)).toBe(true);
    expect(labelEl.textContent).toBe("API key");

    expect(input.placeholder).toBe("sk-...");
    expect(aliasInput.placeholder).toBe(" ");

    const support = document.getElementById(input.getAttribute("aria-describedby"));
    expect(support.textContent).toBe("Keep it secret");
    expect(labelEl.contains(support)).toBe(false);
  });

  it("marks the control invalid, swaps the hint for the error, and hides collapsed support from assistive tech", async () => {
    await render(
      h(
        Field,
        { label: "Endpoint", hint: "Full URL", error: "Invalid URL" },
        h(Input, { value: "bad", onChange: () => {} }),
      ),
    );
    const input = host.querySelector("input");
    const support = document.getElementById(input.getAttribute("aria-describedby"));
    const supportWrap = host.querySelector(".ui-field-support-wrap");

    expect(input.getAttribute("aria-invalid")).toBe("true");
    expect(support.textContent).toBe("Invalid URL");
    expect(supportWrap.getAttribute("aria-hidden")).toBeNull();
    expect(host.textContent).toContain("error");

    await render(
      h(
        Field,
        { label: "Endpoint", hint: "Full URL" },
        h(Input, { value: "https://example.com", onChange: () => {} }),
      ),
    );
    expect(input.getAttribute("aria-invalid")).toBeNull();
    const hint = document.getElementById(input.getAttribute("aria-describedby"));
    expect(hint.textContent).toBe("Full URL");

    await render(
      h(
        Field,
        { label: "Endpoint" },
        h(Input, { value: "https://example.com", onChange: () => {} }),
      ),
    );
    expect(input.getAttribute("aria-describedby")).toBeNull();
    expect(supportWrap.getAttribute("aria-hidden")).toBe("true");
    expect(host.textContent).toContain("Full URL");
  });

  it("keeps a control's own aria attributes over the field's", async () => {
    await render(
      h(
        Field,
        { label: "Notes", error: "Too long" },
        h(Textarea, { "aria-invalid": false, "aria-describedby": "own" }),
      ),
    );
    const textarea = host.querySelector("textarea");
    expect(textarea.getAttribute("aria-invalid")).toBe("false");
    expect(textarea.getAttribute("aria-describedby")).toBe("own");
  });
});

describe("Select", () => {
  it("renders a native select with field styling, forwards native props, and works inside a Dialog", async () => {
    const onChange = vi.fn();
    const onClose = vi.fn();
    function Harness() {
      const [val, setVal] = React.useState("b");
      return h(
        Dialog,
        { open: true, onClose, title: "Settings" },
        h(
          Field,
          { label: "Plan" },
          h(
            Select,
            {
              name: "plan",
              required: true,
              value: val,
              onChange: (e) => {
                onChange(e.target.value);
                setVal(e.target.value);
              },
            },
            h("option", { value: "a" }, "Alpha"),
            h("option", { value: "b" }, "Beta"),
          ),
        ),
      );
    }

    await render(h(Harness));
    const select = document.body.querySelector('select[name="plan"]');
    expect(select).toBeTruthy();
    expect(select.required).toBe(true);
    expect(select.value).toBe("b");
    expect(select.closest(".ui-field-box").textContent).toContain("expand_more");

    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    await act(async () => {
      setter.call(select, "a");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith("a");
    expect(select.value).toBe("a");
  });

  it("supports an empty placeholder option and allows picking a value", async () => {
    const onChange = vi.fn();
    await render(
      h(
        Field,
        { label: "Region" },
        h(
          Select,
          { defaultValue: "", onChange: (e) => onChange(e.target.value) },
          h("option", { value: "" }, "Choose a region…"),
          h("option", { value: "eu" }, "Europe"),
        ),
      ),
    );
    const select = host.querySelector("select");
    expect(select.disabled).toBe(false);
    expect(select.value).toBe("");
    expect(select.options[0].textContent).toBe("Choose a region…");

    const setter = Object.getOwnPropertyDescriptor(HTMLSelectElement.prototype, "value").set;
    await act(async () => {
      setter.call(select, "eu");
      select.dispatchEvent(new Event("change", { bubbles: true }));
    });
    expect(onChange).toHaveBeenCalledWith("eu");
    expect(select.value).toBe("eu");
  });

  it("cannot be opened while loading or empty", async () => {
    await render(
      h(
        "div",
        null,
        h(
          Select,
          { "aria-label": "Loading select", loading: true },
          h("option", { value: "a" }, "A"),
        ),
        h(Select, { "aria-label": "Empty select" }),
      ),
    );
    const [loadingSel, emptySel] = [...host.querySelectorAll("select")];
    expect(loadingSel.disabled).toBe(true);
    expect(loadingSel.getAttribute("aria-busy")).toBe("true");
    expect(loadingSel.getAttribute("aria-disabled")).toBe("true");
    expect(emptySel.disabled).toBe(true);
    expect(emptySel.getAttribute("aria-disabled")).toBe("true");
  });
});
