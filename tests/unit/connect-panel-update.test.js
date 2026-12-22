// @vitest-environment happy-dom
import { act, createElement } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components", () => ({ ModelSelectModal: () => null }));
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { ConnectPanel } =
  await import("@/app/(dashboard)/dashboard/cli-tools/connect/ConnectPanel.tsx");

const REGENT_URL = "http://localhost:20137/v1";
const CONNECTED_WITHOUT_MODELS = {
  installed: true,
  hasRegent: true,
  current: { baseUrl: REGENT_URL, hasKey: true, models: {} },
};

let container;
let root;
let posted;

beforeEach(() => {
  posted = [];
  vi.useFakeTimers();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url, { method = "GET", body } = {}) => {
      if (method === "POST") posted.push({ url, body: JSON.parse(body) });
      const isSettings = String(url).endsWith("-settings");
      return Response.json(isSettings ? CONNECTED_WITHOUT_MODELS : {});
    }),
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

async function openPanel(toolId) {
  await act(async () =>
    root.render(createElement(ConnectPanel, { toolId, toolName: toolId, onChanged: () => {} })),
  );
  await act(async () => vi.runAllTimersAsync());
  return [...container.querySelectorAll("button")].find((button) =>
    button.textContent.includes("Update"),
  );
}

describe("the file a tool's settings are written to", () => {
  it("can break after each slash and still copies as the plain path", async () => {
    await openPanel("opencode");
    const line = [...container.querySelectorAll("span")].find((el) =>
      el.textContent.startsWith("Written to"),
    );
    expect(line.textContent).toBe("Written to ~/.config/opencode/opencode.json");
    expect(line.innerHTML.split("<wbr>")).toEqual([
      "Written to ~/",
      ".config/",
      "opencode/",
      "opencode.json",
    ]);
  });
});

describe("updating a connected tool that has no model stored", () => {
  it("updates Oh My Pi, which has no model to choose", async () => {
    const update = await openPanel("omp");
    expect(update.disabled).toBe(false);
    await act(async () => update.click());
    expect(posted).toEqual([
      {
        url: "/api/cli-tools/omp-settings",
        body: expect.objectContaining({ baseUrl: expect.stringMatching(/\/v1$/) }),
      },
    ]);
  });

  it("waits for a model in one of Claude Code's tiers", async () => {
    expect((await openPanel("claude")).disabled).toBe(true);
  });
});
