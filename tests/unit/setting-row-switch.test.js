// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components", () => ({ ModelSelectModal: () => null }));
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));

const { Login } = await import("@/app/(dashboard)/dashboard/profile/settings/Login.tsx");
const { Network, RequestLogging } =
  await import("@/app/(dashboard)/dashboard/profile/settings/General.tsx");
const { CustomerViewSettings } =
  await import("@/app/(dashboard)/dashboard/profile/settings/CustomerView.tsx");
const { PoolFields } =
  await import("@/app/(dashboard)/dashboard/proxy-pools/workbench/dialogs.tsx");
const { ClaudeExtras, CoworkPlugins, HermesExtras } =
  await import("@/app/(dashboard)/dashboard/cli-tools/connect/extras.tsx");

const EXA = { name: "exa", url: "https://exa.example.com" };
const BROWSER = { name: "browser", title: "Browser control", description: "Drives a browser." };

let container;
let root;
let saved;

const record = (patch) => {
  saved.push(patch);
  return Promise.resolve();
};

beforeEach(() => {
  saved = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url, { method, body } = {}) => {
      if (method === "PATCH") saved.push(JSON.parse(body));
      return { ok: true, json: async () => ({}) };
    }),
  );
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const render = (node) => act(async () => root.render(node));

const switchTitled = (title) =>
  [...container.querySelectorAll('[role="switch"]')].find(
    (el) => document.getElementById(el.getAttribute("aria-labelledby"))?.textContent === title,
  );

const settings = (Section, stored) => h(Section, { api: { settings: stored, save: record } });
const pool = { name: "", proxyUrl: "", noProxy: "", isActive: true, strictProxy: false };
const tool = (Extras, props) => h(Extras, { extra: {}, setExtra: record, values: {}, ...props });
const cowork = tool(CoworkPlugins, {
  status: { defaultPlugins: [EXA], localStdioPlugins: [BROWSER] },
});

describe("settings row switches", () => {
  it.each([
    ["Require login", settings(Login, { requireLogin: false }), { requireLogin: true }],
    [
      "Send provider traffic through a proxy",
      settings(Network, { outboundProxyEnabled: false }),
      { outboundProxyEnabled: true },
    ],
    [
      "Save request and response bodies",
      settings(RequestLogging, { enableObservability: true }),
      { enableObservability: false },
    ],
    [
      "Let key holders see their usage",
      settings(CustomerViewSettings, { customerViewEnabled: false }),
      { customerViewEnabled: true },
    ],
    ["Active", h(PoolFields, { form: pool, onChange: record }), { ...pool, isActive: false }],
    [
      "Strict proxy",
      h(PoolFields, { form: pool, onChange: record }),
      { ...pool, strictProxy: true },
    ],
    ["Filter naming requests", h(ClaudeExtras), { ccFilterNaming: true }],
    ["Web search & fetch (Exa)", cowork, { plugins: [EXA] }],
    ["Browser control", cowork, { localPlugins: ["browser"] }],
    ["Speech-to-text through regent", tool(HermesExtras), { audioEnabled: true }],
  ])("%s saves its own setting", async (title, page, change) => {
    await render(page);
    await act(async () => switchTitled(title).click());
    expect(saved).toEqual([change]);
  });

  it("keeps request logging as the environment set it", async () => {
    await render(
      settings(RequestLogging, { requestLogsEnvOverride: true, enableRequestLogs: true }),
    );
    const control = switchTitled("Save request and response bodies");
    await act(async () => control.click());
    expect(control.getAttribute("aria-checked")).toBe("true");
    expect(saved).toEqual([]);
  });

  it("asks before turning login off", async () => {
    await render(settings(Login, { requireLogin: true, hasPassword: false }));
    await act(async () => switchTitled("Require login").click());
    expect(document.querySelector('[role="alertdialog"], [role="dialog"], dialog')).not.toBeNull();
    expect(saved).toEqual([]);
  });
});
