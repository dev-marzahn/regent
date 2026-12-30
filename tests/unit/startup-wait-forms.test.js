// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import EditCompatibleNodeModal from "@/app/(dashboard)/dashboard/providers/[id]/EditCompatibleNodeModal";
import { CustomEndpointForm } from "@/app/(dashboard)/dashboard/providers/workbench/CustomEndpointForm";

let host;
let root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

const render = (element) => act(async () => root.render(element));
const click = (element) => act(async () => element.click());
const button = (label) =>
  [...document.querySelectorAll("button")].find((b) => b.textContent.includes(label));
const waitField = () =>
  [...document.querySelectorAll("[role=combobox]")].find((box) =>
    document.getElementById(box.getAttribute("aria-labelledby"))?.textContent.includes("Startup"),
  );
const announcedText = (element) => {
  const copy = element.cloneNode(true);
  copy.querySelectorAll("[aria-hidden]").forEach((hidden) => hidden.remove());
  return copy.textContent;
};
const offeredWaits = async () => {
  await click(waitField());
  const texts = [...document.querySelectorAll("[role=option]")].map(announcedText);
  await click(waitField());
  return texts;
};
const pickWait = async (seconds) => {
  await click(waitField());
  await click(document.querySelector(`[role=option][data-value="${seconds}"]`));
};
const type = (input, value) =>
  act(async () => {
    Reflect.set(HTMLInputElement.prototype, "value", value, input);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

const OPTIONS = ["Off", "Up to 1 minute", "Up to 2 minutes", "Up to 5 minutes", "Up to 10 minutes"];

describe.each([false, true])("the edit dialog (Anthropic-compatible: %s)", (isAnthropic) => {
  const show = (startupWaitSeconds, onSave) => {
    const node = { id: "n", name: "Box", prefix: "box", baseUrl: "https://box.example/v1" };
    return render(
      h(EditCompatibleNodeModal, {
        isOpen: true,
        node: { ...node, startupWaitSeconds },
        onSave,
        onClose() {},
        isAnthropic,
      }),
    );
  };

  it.each([
    { stored: undefined, shown: "Off", saved: 0 },
    { stored: 300, shown: "Up to 5 minutes", saved: 300 },
    { stored: 601, shown: "Up to 10 minutes", saved: 600 },
    { stored: -5, shown: "Off", saved: 0 },
    { stored: "120", shown: "Off", saved: 0 },
  ])("shows $shown for a stored $stored and saves it untouched", async (wait) => {
    const onSave = vi.fn();
    await show(wait.stored, onSave);
    expect(waitField().textContent).toBe(wait.shown);
    expect(await offeredWaits()).toEqual(OPTIONS);

    await click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ startupWaitSeconds: wait.saved }),
    );
  });

  it.each([
    { stored: 1, shown: "Up to 1 second", place: 1 },
    { stored: 90, shown: "Up to 90 seconds", place: 2 },
    { stored: 180, shown: "Up to 3 minutes", place: 3 },
  ])("offers a saved $stored in its place, also after another pick", async (wait) => {
    const onSave = vi.fn();
    await show(wait.stored, onSave);
    expect(waitField().textContent).toBe(wait.shown);
    await click(button("Save"));
    expect(onSave).toHaveBeenCalledWith(
      expect.objectContaining({ startupWaitSeconds: wait.stored }),
    );

    await pickWait(600);
    expect(waitField().textContent).toBe("Up to 10 minutes");
    expect(await offeredWaits()).toEqual(OPTIONS.toSpliced(wait.place, 0, wait.shown));
  });
});

it("the edit dialog shows the saved wait again after a cancelled choice", async () => {
  const node = { id: "n", name: "Box", prefix: "box", startupWaitSeconds: 120 };
  const show = (isOpen) =>
    render(h(EditCompatibleNodeModal, { isOpen, node, onSave() {}, onClose() {} }));
  await show(true);
  await pickWait(600);
  expect(waitField().textContent).toBe("Up to 10 minutes");

  await show(false);
  await show(true);
  expect(waitField().textContent).toBe("Up to 2 minutes");
});

it.each(["openai", "anthropic"])("the %s create form sends the chosen wait", async (flavor) => {
  const sent = vi.fn();
  vi.stubGlobal("fetch", async (url, { body }) => {
    sent(url, JSON.parse(body));
    return Response.json({ node: { id: "n", name: "Box" } });
  });
  await render(h(CustomEndpointForm, { flavor, onCreated() {} }));
  expect(waitField().textContent).toBe("Off");
  expect(await offeredWaits()).toEqual(OPTIONS);

  await type(host.querySelectorAll("input")[0], "Box");
  await type(host.querySelector("input[type=url]"), "https://box.example/v1");
  await pickWait(300);
  await click(button("Create endpoint"));
  expect(sent).toHaveBeenCalledWith(
    "/api/provider-nodes",
    expect.objectContaining({ startupWaitSeconds: 300 }),
  );
});
