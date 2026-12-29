// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { initRuntimeI18n, reloadTranslations } from "@/i18n/runtime";
import { ProviderOverview } from "@/app/(dashboard)/dashboard/providers/workbench/ProviderOverview";
import { Overview } from "@/app/(dashboard)/dashboard/proxy-pools/workbench/Overview";
import { RelayDialog } from "@/app/(dashboard)/dashboard/proxy-pools/workbench/dialogs";
import { ReferenceThatSurvivesGarbageCollection } from "./helpers/heldReference.js";

const POOL_SENTENCE =
  "<b>{active} active {active|proxy|proxies}</b> of {total}, used by <b>{connections} {connections|connection|connections}</b> · {unreachable} unreachable. Assign a pool to a connection on its provider page.";
const TOKEN_STEP = "Create an <b>Organization Token</b> (prefix <b>ddo_</b>)";
const COUNT_LINE = "Showing {count}<hint> · Shift+click to select a range</hint>";
const PIECES_THAT_USED_TO_MIX = {
  active: "活跃",
  connections: "个连接",
  "Organization Token": "组织令牌",
  Showing: "显示",
};
const LITERALS = {
  "zh-CN": {
    ...PIECES_THAT_USED_TO_MIX,
    [POOL_SENTENCE]:
      "共 {total} 个代理，<b>{active} 个活跃</b>，用于 <b>{connections} 个连接</b> · {unreachable} 个无法访问。",
    [TOKEN_STEP]: "创建一个 <b>Organization Token</b>（前缀 <b>ddo_</b>）",
    [COUNT_LINE]: "显示 {count} 个<hint> · 按住 Shift 并点击可选择一个范围</hint>",
    "Showing disabled pools only.": "仅显示已禁用的代理池。",
  },
  id: {
    active: "aktif",
    connections: "koneksi",
    "Organization Token": "Token Organisasi",
    Showing: "Menampilkan",
    disabled: "nonaktif",
  },
};

const POOLS = [
  { id: "a", name: "A", proxyUrl: "http://a.test", isActive: true, boundConnectionCount: 1 },
  { id: "b", name: "B", proxyUrl: "http://b.test", isActive: true, testStatus: "error" },
  { id: "c", name: "C", proxyUrl: "http://c.test", isActive: false },
];

let container;
let root;

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WeakRef", ReferenceThatSurvivesGarbageCollection);
  vi.stubGlobal("fetch", async (url) =>
    Response.json(LITERALS[/literals\/(.+)\.json$/.exec(url)[1]]),
  );
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  document.cookie = "locale=en";
  await reloadTranslations();
  vi.unstubAllGlobals();
});

const show = (element) => act(async () => root.render(element));
const showPools = (list) =>
  show(h(Overview, { api: { pools: list, list }, onOpen: () => {}, onAdd: () => {} }));
const start = (locale) => {
  document.cookie = `locale=${locale}`;
  return act(async () => initRuntimeI18n());
};
const switchTo = (locale) => {
  document.cookie = `locale=${locale}`;
  return act(async () => reloadTranslations());
};
const line = () => container.querySelector("h1 + p");
const boldParts = () => [...line().querySelectorAll("b")].map((part) => part.textContent);

describe("a summary line with bold numbers", () => {
  it("is wholly translated once the translations arrive, and follows a change of language", async () => {
    await showPools(POOLS);
    const english =
      "2 active proxies of 3, used by 1 connection · 1 unreachable. Assign a pool to a connection on its provider page.";
    expect(line().textContent).toBe(english);

    await start("zh-CN");
    expect(line().textContent).toBe("共 3 个代理，2 个活跃，用于 1 个连接 · 1 个无法访问。");
    expect(boldParts()).toEqual(["2 个活跃", "1 个连接"]);

    await switchTo("id");
    expect(line().textContent).toBe(english);
    expect(boldParts()).toEqual(["2 active proxies", "1 connection"]);
  });

  it("reads right for one and for many in English", async () => {
    await showPools([{ ...POOLS[0], boundConnectionCount: 2 }]);
    expect(line().textContent).toBe(
      "1 active proxy of 1, used by 2 connections. Assign a pool to a connection on its provider page.",
    );

    const overview = (totals) =>
      show(h(ProviderOverview, { totals, attention: [], live: [], testing: null }));
    await overview({ live: 1, healthy: 1, failing: 1 });
    expect(line().textContent).toBe(
      "1 provider and 1 healthy account in rotation · 1 needs attention.",
    );
    await overview({ live: 2, healthy: 3, failing: 0 });
    expect(line().textContent).toBe("2 providers and 3 healthy accounts in rotation · all clear.");
  });
});

describe("a setup step with bold names", () => {
  it("is wholly translated or wholly English, and follows a change of language while the dialog is open", async () => {
    await show(h(RelayDialog, { api: {}, initialKind: "deno", onClose: () => {} }));
    const step = () => document.querySelector("[role=dialog] ol > li:nth-child(3)");
    const boldNames = () => [...step().querySelectorAll("b")].map((name) => name.textContent);
    const english = "Create an Organization Token (prefix ddo_)";
    expect(step().textContent).toBe(english);

    await start("zh-CN");
    expect(step().textContent).toBe("创建一个 Organization Token（前缀 ddo_）");
    expect(boldNames()).toEqual(["Organization Token", "ddo_"]);

    await switchTo("id");
    expect(step().textContent).toBe(english);
    expect(boldNames()).toEqual(["Organization Token", "ddo_"]);
  });
});

describe("the lines about the pools shown", () => {
  const lineStarting = (text) =>
    [...container.querySelectorAll("span, p")].find((element) =>
      element.textContent.startsWith(text),
    )?.textContent;

  it("count the pools wholly in the chosen language or wholly in English", async () => {
    await showPools(POOLS);
    await start("zh-CN");
    expect(lineStarting("显示")).toBe("显示 3 个 · 按住 Shift 并点击可选择一个范围");

    await switchTo("id");
    expect(lineStarting("Showing")).toBe("Showing 3 · Shift+click to select a range");
    expect(container.textContent).not.toContain("Menampilkan");
  });

  it("name the filter that finds none wholly in the chosen language or wholly in English", async () => {
    await showPools([POOLS[0]]);
    await start("zh-CN");
    const disabledFilter = [...container.querySelectorAll("button")].find(
      (button) => button.textContent === "Disabled",
    );
    await act(async () => disabledFilter.click());
    await vi.waitFor(() => expect(container.textContent).toContain("仅显示已禁用的代理池。"));

    await switchTo("id");
    expect(container.textContent).toContain("Showing disabled pools only.");
  });
});

describe("a text translated on its own", () => {
  it("keeps the spaces around it", async () => {
    await show(h("p", null, h("b", null, "2"), " active ", h("b", null, "now")));
    await start("zh-CN");
    expect(container.textContent).toBe("2 活跃 now");
  });
});
