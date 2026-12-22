// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: () => {}, push: () => {} }),
  useSearchParams: () => new URLSearchParams(openTool ? { tool: openTool } : {}),
}));
vi.mock("@/shared/components", () => ({
  ModelSelectModal: ({ onSelect, onClose }) =>
    createElement(
      "button",
      {
        onClick: () => {
          onSelect({ value: "demo/model" });
          onClose();
        },
      },
      "Demo model",
    ),
}));
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { CliToolsWorkbench } =
  await import("@/app/(dashboard)/dashboard/cli-tools/workbench/CliToolsWorkbench.tsx");

const UNREADABLE = "The settings file has a syntax error";

let root;
let connected;
let unreadable;
let openTool;
let statusesHeld;

beforeEach(() => {
  connected = { opencode: false, droid: false, kilo: false };
  unreadable = [];
  openTool = null;
  statusesHeld = Promise.resolve();
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, { method = "GET" } = {}) => {
      if (method === "POST") {
        const id = url.match(/\/([^/]+)-settings$/)[1];
        if (unreadable.includes(id)) return Response.json({ error: UNREADABLE }, { status: 409 });
        connected[id] = true;
        return Response.json({ success: true });
      }
      if (!url.endsWith("/all-statuses")) return Response.json({});
      await statusesHeld;
      return Response.json(
        Object.fromEntries(
          Object.entries(connected).map(([id, hasRegent]) => [id, { installed: true, hasRegent }]),
        ),
      );
    }),
  );
  const container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const dialog = () => document.querySelector("[role=dialog]");

function withoutHidden(element) {
  const copy = element.cloneNode(true);
  for (const hidden of copy.querySelectorAll("[aria-hidden=true]")) hidden.remove();
  return copy;
}

const spoken = (row) => [...withoutHidden(row).children].map((child) => child.textContent);

const dialogTools = () => [...dialog().querySelectorAll("li")].map(spoken);
const dialogTitle = () => dialog().querySelector("h2").textContent;
const findButton = (scope, label) =>
  [...scope.querySelectorAll("button")].find(
    (button) => withoutHidden(button).textContent === label,
  );

const settle = () => act(async () => vi.runAllTimersAsync());

async function openPage() {
  await act(async () => root.render(createElement(CliToolsWorkbench)));
  await settle();
}

async function click(scope, label) {
  await act(async () => findButton(scope, label).click());
  await settle();
}

function holdStatuses() {
  const held = Promise.withResolvers();
  statusesHeld = held.promise;
  return async () => {
    held.resolve();
    await settle();
  };
}

async function connectAll() {
  await click(document, "Connect all");
  await click(dialog(), "Choose");
  await click(document, "Demo model");
  await click(dialog(), "Connect all");
}

it("a run with failures keeps every tool, and the next run offers only the failed ones", async () => {
  unreadable = ["opencode", "droid"];
  await openPage();
  await connectAll();

  expect(dialogTitle()).toBe("Connect 3 tools");
  expect(dialogTools()).toEqual([
    ["OpenCode", "Failed", UNREADABLE],
    ["Factory Droid", "Failed", UNREADABLE],
    ["Kilo Code", "Connected"],
  ]);

  await click(dialog(), "Done");
  await click(document, "Connect all");
  expect(dialogTitle()).toBe("Connect 2 tools");
  expect(dialogTools()).toEqual([["OpenCode"], ["Factory Droid"]]);
});

it("a run can't be closed before the page knows which tools it connected", async () => {
  unreadable = ["opencode", "droid"];
  await openPage();
  const releaseStatuses = holdStatuses();
  await connectAll();

  expect(findButton(dialog(), "Done")).toBeUndefined();
  expect(findButton(dialog(), "Cancel").disabled).toBe(true);

  await releaseStatuses();
  await click(dialog(), "Done");
  await click(document, "Connect all");
  expect(dialogTools()).toEqual([["OpenCode"], ["Factory Droid"]]);
});

it("a dialog opened while the statuses reload drops the tool that was just connected", async () => {
  openTool = "kilo";
  await openPage();
  await click(document, "Choose");
  await click(document, "Demo model");
  const releaseStatuses = holdStatuses();
  await click(document, "Connect");
  await click(document, "Connect all");
  expect(dialogTools()).toEqual([["OpenCode"], ["Factory Droid"], ["Kilo Code"]]);

  await releaseStatuses();
  expect(dialogTitle()).toBe("Connect 2 tools");
  expect(dialogTools()).toEqual([["OpenCode"], ["Factory Droid"]]);
});

it("a run that connects every tool keeps them listed, and the page shows them connected", async () => {
  await openPage();
  await connectAll();

  expect(dialogTitle()).toBe("Connect 3 tools");
  expect(dialogTools()).toEqual([
    ["OpenCode", "Connected"],
    ["Factory Droid", "Connected"],
    ["Kilo Code", "Connected"],
  ]);

  await click(dialog(), "Done");
  expect(dialog()).toBeNull();
  expect(document.body.textContent).toMatch(/3 of \d+ tools point at regent/);
  expect(document.body.textContent).not.toContain("installed but not connected");
  expect(findButton(document, "Connect all")).toBeUndefined();
});
