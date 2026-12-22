// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { Field, Input, Textarea } from "@/ui/Field";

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
