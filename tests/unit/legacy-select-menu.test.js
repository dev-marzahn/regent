// @vitest-environment happy-dom
import { act, createElement as h, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import AddApiKeyModal from "@/app/(dashboard)/dashboard/providers/[id]/AddApiKeyModal";
import NoAuthProxyCard from "@/shared/components/NoAuthProxyCard";
import Select from "@/shared/components/Select";

const POOLS = [
  { id: "p1", name: "Office egress" },
  { id: "p2", name: "Residential EU" },
];

let root;
let host;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const render = (node) => act(async () => root.render(node));
const click = (element) => act(async () => element.click());
const press = async (element) => {
  await act(async () =>
    element.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true })),
  );
  await click(element);
};
const dropdowns = () => [...document.querySelectorAll("[role=combobox]")];
const dropdown = (label) =>
  dropdowns().find(
    (field) => document.getElementById(field.getAttribute("aria-labelledby")).textContent === label,
  );
const menu = () => document.querySelector("[role=listbox]");
const options = () => [...menu().querySelectorAll("[role=option]")];
const pick = async (label, value) => {
  await click(dropdown(label));
  await click(options().find((option) => option.dataset.value === value));
};

function stubSettings(settings) {
  const patches = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, { method, body } = {}) => {
      if (method === "PATCH") patches.push(JSON.parse(body));
      return Response.json(url.startsWith("/api/proxy-pools") ? { proxyPools: POOLS } : settings);
    }),
  );
  return patches;
}

async function type(selector, value) {
  const input = document.querySelector(selector);
  await act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
}

function RequiredProviderForm() {
  const [provider, setProvider] = useState("");
  const [error, setError] = useState(null);
  const submit = (event) => {
    event.preventDefault();
    setError(provider ? null : "Please select a provider");
  };
  return h(
    "form",
    { onSubmit: submit },
    h(Select, {
      label: "Provider",
      options: [{ value: "openai", label: "OpenAI" }],
      value: provider,
      onChange: (event) => setProvider(event.target.value),
      error,
      required: true,
    }),
    h("button", { type: "submit" }, "Create"),
  );
}

describe("dropdowns of the older pages", () => {
  it("saves the proxy pool picked in the add-key dialog", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => Response.json({ valid: true })),
    );
    const onSave = vi.fn();
    await render(
      h(AddApiKeyModal, {
        isOpen: true,
        provider: "openai",
        proxyPools: POOLS,
        onSave,
        onClose: () => {},
      }),
    );
    await type("input[placeholder='Production Key']", "Demo");
    await type("input[type=password]", "sk-demo");
    await pick("Proxy Pool", "p2");
    expect(menu()).toBeNull();
    expect(dropdown("Proxy Pool").textContent).toBe("Residential EU");
    await click(
      [...document.querySelectorAll("button")].find((button) =>
        button.textContent.startsWith("Save"),
      ),
    );
    expect(onSave.mock.calls[0][0].proxyPoolId).toBe("p2");
  });

  it("saves a no-auth provider's proxy pool and rotation", async () => {
    const patches = stubSettings({ providerStrategies: { other: { rotateStrategy: "random" } } });
    await render(h(NoAuthProxyCard, { providerId: "opencode" }));
    await pick("Proxy pool", "p1");
    await pick("Rotation", "round-robin");
    expect(patches.map(({ providerStrategies }) => providerStrategies)).toEqual([
      { other: { rotateStrategy: "random" }, opencode: { proxyPoolId: "p1" } },
      {
        other: { rotateStrategy: "random" },
        opencode: { proxyPoolId: "p1", rotateStrategy: "round-robin" },
      },
    ]);
    expect(dropdown("Proxy pool").disabled).toBe(true);
  });

  it("lets a form name its own missing fields", async () => {
    await render(h(RequiredProviderForm));
    expect(dropdown("Provider*").getAttribute("aria-required")).toBe("true");
    await click(host.querySelector("button[type=submit]"));
    expect(host.textContent).toContain("Please select a provider");
    expect(dropdown("Provider*").getAttribute("aria-invalid")).toBe("true");
  });

  it("closes the menu on a press on its label and leaves it closed", async () => {
    await render(h(RequiredProviderForm));
    await press(host.querySelector("label"));
    expect(menu()).not.toBeNull();
    await press(host.querySelector("label"));
    expect(menu()).toBeNull();
  });

  it("shows label, required mark, placeholder, hint, error and disabled state", async () => {
    const props = {
      label: "Provider",
      placeholder: "Select a provider",
      hint: "Where requests go",
      value: "",
      onChange: () => {},
      options: [{ value: "openai", label: "OpenAI" }],
    };
    await render(h(Select, { ...props, required: true }));
    expect(host.querySelector("label").textContent).toBe("Provider*");
    expect(dropdowns()[0].textContent).toBe("Select a provider");
    expect(host.textContent).toContain("Where requests go");

    await click(host.querySelector("label"));
    expect(options().map((option) => option.dataset.value)).toEqual(["openai"]);

    await render(h(Select, { ...props, error: "Choose one", disabled: true }));
    expect(menu()).toBeNull();
    expect(host.textContent).toContain("Choose one");
    expect(host.textContent).not.toContain("Where requests go");
    expect(dropdowns()[0].getAttribute("aria-invalid")).toBe("true");
    expect(dropdowns()[0].disabled).toBe(true);
  });
});
