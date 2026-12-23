// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components", () => ({ ModelSelectModal: () => null }));

const { ManualConfigDialog } =
  await import("@/app/(dashboard)/dashboard/cli-tools/connect/dialogs.tsx");

const KEY = "demo-key-for-the-manual-dialog";
const VALUES = {
  baseUrl: "http://localhost:20137/v1",
  apiKey: KEY,
  models: ["openai/gpt-5"],
  slots: {},
  options: {},
  extra: {},
  scope: "",
};

let host;
let root;

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
  await act(async () =>
    root.render(
      createElement(ManualConfigDialog, {
        open: true,
        onClose: () => {},
        toolId: "codex",
        toolName: "Codex",
        values: VALUES,
        apiKey: { id: "laptop", name: "Laptop", key: KEY },
      }),
    ),
  );
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.unstubAllGlobals();
});

const press = (label) =>
  act(async () =>
    [...document.querySelectorAll("button")].find((b) => b.textContent.includes(label)).click(),
  );

it("masks the key in the files to paste until it is asked for", async () => {
  expect(document.body.textContent).toContain("~/.codex/config.toml");
  expect(document.body.textContent).not.toContain(KEY);

  await press("Show key");
  expect(document.body.textContent).toContain(`Bearer ${KEY}`);

  await press("Hide key");
  expect(document.body.textContent).not.toContain(KEY);
});
