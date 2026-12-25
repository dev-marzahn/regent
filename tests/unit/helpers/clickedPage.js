import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, vi } from "vite-plus/test";

export const PICKED_MODEL = "openai/gpt-demo";

export const ModelPickerStub = ({ title, onSelect }) =>
  h(
    "div",
    { role: "dialog", "aria-label": title },
    h("button", { onClick: () => onSelect({ value: PICKED_MODEL }) }, "Pick the demo model"),
  );

const spokenName = (el) => {
  const label = el.getAttribute("aria-label");
  if (label) return label;
  const visible = el.cloneNode(true);
  for (const icon of visible.querySelectorAll("[aria-hidden], .material-symbols-outlined"))
    icon.remove();
  return visible.textContent.trim();
};

export function clickedPage() {
  const page = { requests: [], routes: {} };
  let container;
  let root;

  beforeEach(() => {
    vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
    vi.stubGlobal(
      "EventSource",
      class extends EventTarget {
        close() {}
      },
    );
    page.requests = [];
    page.routes = {};
    vi.stubGlobal("fetch", async (url, { method = "GET", body } = {}) => {
      const path = String(url).split("?")[0];
      if (method !== "GET") page.requests.push({ method, path, body: body && JSON.parse(body) });
      const { status = 200, ...reply } = page.routes[`${method} ${path}`] ?? {};
      return Response.json(reply, { status });
    });
    container = document.body.appendChild(document.createElement("div"));
    root = createRoot(container);
  });

  afterEach(async () => {
    await act(async () => root.unmount());
    container.remove();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  page.render = (element) => act(async () => root.render(element));
  page.settle = (check) =>
    vi.waitFor(async () => {
      await act(() => new Promise((resolve) => setTimeout(resolve)));
      return check();
    });
  page.findButton = (name, within = document) =>
    [...within.querySelectorAll("button")].find((el) => spokenName(el) === name);
  page.closestWithButton = (el, name) => {
    let around = el;
    while (around && !page.findButton(name, around)) around = around.parentElement;
    return around;
  };
  page.click = async (name, within) => {
    const button = await page.settle(() => {
      const found = page.findButton(name, within);
      expect(found, `a button named "${name}"`).toBeTruthy();
      return found;
    });
    await page.press(button);
  };
  page.press = (el) => act(async () => el.click());
  page.type = (field, value) =>
    act(async () => {
      Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), "value").set.call(field, value);
      field.dispatchEvent(new Event("input", { bubbles: true }));
    });
  page.dialog = (title) =>
    [...document.querySelectorAll("[role=dialog], [role=alertdialog]")].find(
      (el) => el.getAttribute("aria-label") === title || el.textContent.includes(title),
    );

  return page;
}
