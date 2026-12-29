// @vitest-environment happy-dom
import { createElement as h, act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const Input = (await import("@/shared/components/Input")).default;
const Select = (await import("@/shared/components/Select")).default;
const Button = (await import("@/shared/components/Button")).default;
const Toggle = (await import("@/shared/components/Toggle")).default;
const { Checkbox } = await import("@/ui/Checkbox");
const { CodeBlock } = await import("@/ui/CodeBlock");
const AddApiKeyModal = (await import("@/app/(dashboard)/dashboard/providers/[id]/AddApiKeyModal"))
  .default;
const ConnectionRow = (await import("@/app/(dashboard)/dashboard/providers/[id]/ConnectionRow"))
  .default;
const { Overview } = await import("@/app/(dashboard)/dashboard/proxy-pools/workbench/Overview");

let container;
let root;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});
afterEach(() => {
  act(() => {
    root.unmount();
  });
  container.remove();
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});
const render = (el) => {
  act(() => {
    root.render(el);
  });
};
const click = (el) => {
  act(() => {
    el.click();
  });
};

function visibleText(node) {
  const c = node.cloneNode(true);
  for (const x of c.querySelectorAll("[aria-hidden=true]")) x.remove();
  return c.textContent.trim();
}

function labelOf(el) {
  if (el.getAttribute("aria-label")) return el.getAttribute("aria-label");
  if (el.id) {
    const l = document.querySelector(`label[for="${CSS.escape(el.id)}"]`);
    if (l) return visibleText(l);
  }
  const wrap = el.closest("label");
  return wrap ? visibleText(wrap) : "";
}

describe("legacy Input / Select", () => {
  it("ties the visible label to the control", () => {
    render(
      h("div", null, [
        h(Input, { key: "i", label: "Priority", type: "number", value: 1, onChange: () => {} }),
        h(Select, {
          key: "s",
          label: "Proxy Pool",
          value: "a",
          onChange: () => {},
          options: [{ value: "a", label: "A" }],
        }),
      ]),
    );
    expect(labelOf(container.querySelector("input"))).toBe("Priority");
    expect(labelOf(container.querySelector("[role=combobox]"))).toBe("Proxy Pool");
  });

  it("keeps a caller-supplied id", () => {
    render(h(Input, { label: "Name", id: "my-name", value: "", onChange: () => {} }));
    expect(container.querySelector("input").id).toBe("my-name");
    expect(container.querySelector("label").getAttribute("for")).toBe("my-name");
  });
});

describe("legacy Button / Toggle", () => {
  it("renders a clickable button across sizes", () => {
    const clicks = [];
    for (const size of ["xs", "sm", "md"]) {
      render(h(Button, { size, onClick: () => clicks.push(size) }, "Go"));
      click(container.querySelector("button"));
    }
    expect(clicks).toEqual(["xs", "sm", "md"]);
  });

  it("exposes switch role and toggles on click", () => {
    const onChange = vi.fn();
    render(h(Toggle, { checked: false, onChange, label: "Active", size: "sm" }));
    const sw = container.querySelector("[role=switch]");
    expect(sw.getAttribute("aria-checked")).toBe("false");
    click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
  });
});

describe("Checkbox", () => {
  it("supports bare aria-label and fires onChange on click", () => {
    const onChange = vi.fn();
    render(h(Checkbox, { "aria-label": "Select A", checked: false, onChange }));
    const input = container.querySelector("input[type=checkbox]");
    expect(input.getAttribute("aria-label")).toBe("Select A");
    click(input);
    expect(onChange).toHaveBeenCalledOnce();
  });

  it("associates its caption as the accessible label", () => {
    render(h(Checkbox, { label: "Select all", checked: true, onChange: () => {} }));
    expect(labelOf(container.querySelector("input"))).toBe("Select all");
  });
});

describe("CodeBlock", () => {
  it("makes the scrollable body keyboard-focusable and named", () => {
    render(h(CodeBlock, { title: "settings.json", text: "{}" }));
    const pre = container.querySelector("pre");
    expect(pre.tabIndex).toBe(0);
    expect(pre.getAttribute("aria-label")).toBe("settings.json");
  });

  it("takes an explicit label when the title is a node", () => {
    render(h(CodeBlock, { title: h("b", null, "x"), label: "Client request", text: "{}" }));
    expect(container.querySelector("pre").getAttribute("aria-label")).toBe("Client request");
  });
});

describe("provider add-key dialog", () => {
  it("labels every field", () => {
    render(
      h(AddApiKeyModal, {
        isOpen: true,
        provider: "openai",
        providerName: "OpenAI",
        proxyPools: [{ id: "p1", name: "Office egress" }],
        onSave: () => {},
        onClose: () => {},
      }),
    );
    const fields = document.querySelectorAll("[role=dialog] :is(input, [role=combobox])");
    expect(fields.length).toBeGreaterThanOrEqual(4);
    for (const f of fields) expect(labelOf(f), f.outerHTML).not.toBe("");
  });
});

describe("connection row", () => {
  it("exposes accessible Move up and Move down buttons", () => {
    const onMoveUp = vi.fn();
    const onMoveDown = vi.fn();
    render(
      h(ConnectionRow, {
        connection: { id: "c1", name: "Demo", isActive: true, priority: 1 },
        proxyPools: [],
        isOAuth: false,
        isFirst: false,
        isLast: false,
        onMoveUp,
        onMoveDown,
        onToggleActive: () => {},
        onUpdateProxy: () => {},
        onEdit: () => {},
        onDelete: () => {},
      }),
    );
    click(container.querySelector('[aria-label="Move up"]'));
    click(container.querySelector('[aria-label="Move down"]'));
    expect(onMoveUp).toHaveBeenCalledOnce();
    expect(onMoveDown).toHaveBeenCalledOnce();
  });
});

describe("proxy pools overview", () => {
  it("names each row checkbox and selects every row via Select all", () => {
    const pools = [
      { id: "a", name: "Office egress", proxyUrl: "http://a", isActive: true },
      { id: "b", name: "Residential EU", proxyUrl: "http://b", isActive: true },
    ];
    render(h(Overview, { api: { pools, list: pools }, onOpen: () => {}, onAdd: () => {} }));
    const boxes = [...container.querySelectorAll("input[type=checkbox]")];
    expect(boxes.map(labelOf)).toEqual(
      expect.arrayContaining(["Select Office egress", "Select Residential EU"]),
    );
    const all = [...container.querySelectorAll("label")].find(
      (l) => visibleText(l) === "Select all",
    );
    click(all.querySelector("input"));
    const rows = [...container.querySelectorAll("input[aria-label^='Select ']")];
    expect(rows.every((r) => r.checked)).toBe(true);
    expect(container.textContent).toContain("Unselect all");
  });
});

describe("MITM page", () => {
  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ running: false, dnsStatus: {} }) })),
    );
  });

  it("loads its data, labels every text field and loads tool mappings on expand", async () => {
    const MitmPageClient = (await import("@/app/(dashboard)/dashboard/mitm/MitmPageClient"))
      .default;
    await act(async () => root.render(h(MitmPageClient)));
    const urls = fetch.mock.calls.map(([u]) => String(u));
    expect(urls).toEqual(
      expect.arrayContaining(["/api/providers", "/api/keys", "/api/models/alias"]),
    );
    expect(urls).not.toContain("/api/settings");
    for (const input of container.querySelectorAll("input[type=text]"))
      expect(labelOf(input), input.outerHTML).not.toBe("");

    const toggle = [...container.querySelectorAll("div.hover\\:cursor-pointer")].find((b) =>
      /Antigravity/i.test(b.textContent),
    );
    await act(async () => toggle.click());
    expect(fetch.mock.calls.some(([u]) => String(u).includes("antigravity-mitm/alias"))).toBe(true);
  });
});
