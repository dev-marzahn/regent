// @vitest-environment happy-dom
import { act, createElement as h, startTransition, use, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const DASHBOARD = "@/app/(dashboard)/dashboard";
const { MediaWorkbench } = await import(`${DASHBOARD}/media-providers/workbench/MediaWorkbench`);
const { PipelinesWorkbench } = await import(
  `${DASHBOARD}/request-pipelines/workbench/PipelinesWorkbench`
);
const { ProvidersWorkbench } = await import(`${DASHBOARD}/providers/workbench/ProvidersWorkbench`);
const { ProxyPoolsWorkbench } = await import(
  `${DASHBOARD}/proxy-pools/workbench/ProxyPoolsWorkbench`
);
const { QuotaPage } = await import(`${DASHBOARD}/quota/workbench/QuotaPage`);
const { FrameSlotsProvider } = await import("@/ui/frame/slots");

const REPLIES = {
  "/api/combos": { combos: [{ id: "c1", name: "demo-search", kind: "webSearch", models: [] }] },
  "/api/proxy-pools": { proxyPools: [{ id: "p1", name: "Berlin", proxyUrl: "http://proxy.test" }] },
  "/api/settings": { requestPipelines: [{ name: "trim", rules: [] }] },
  "/api/providers/client": {
    connections: [{ id: "a1", provider: "codex", authType: "oauth", name: "Demo", isActive: true }],
  },
};

let host;
let root;
let answer;
let held;
let answerHeld;
let arrival;

beforeEach(() => {
  arrival = Promise.resolve();
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal(
    "EventSource",
    class extends EventTarget {
      close() {}
    },
  );
  held = new Set();
  const answered = new Promise((resolve) => (answer = resolve));
  const heldAnswered = new Promise((resolve) => (answerHeld = resolve));
  vi.stubGlobal("fetch", async (url) => {
    const path = String(url).split("?")[0];
    await (held.has(path) ? heldAnswered : answered);
    return Response.json(REPLIES[path] ?? {});
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete Element.prototype.animate;
  vi.unstubAllGlobals();
});

function RoutedLikeNext({ page, firstParams }) {
  const [params, setParams] = useState(firstParams);
  const [router] = useState(() => {
    const replace = (href) => {
      const next = arrival.then(() => new URLSearchParams(href.split("?")[1]));
      startTransition(() => setParams(next));
    };
    return { push: replace, replace };
  });
  const provided = [
    [AppRouterContext, router],
    [PathnameContext, "/dashboard"],
    [SearchParamsContext, use(params)],
  ];
  return provided.reduce(
    (children, [context, value]) => h(context.Provider, { value }, children),
    h(
      FrameSlotsProvider,
      null,
      h("div", { "data-address": use(params) }, h(page.component, page.props)),
    ),
  );
}

const open = (page) => {
  const firstParams = Promise.resolve(new URLSearchParams(page.search));
  return act(async () => root.render(h(RoutedLikeNext, { page, firstParams })));
};
const settle = (check) =>
  vi.waitFor(async () => {
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    check();
  });
const address = () => host.querySelector("[data-address]").dataset.address;
const recordDetailMotions = () => {
  const motions = [];
  Element.prototype.animate = function (frames) {
    if (this.matches("main")) motions.push(frames);
    return { finished: new Promise(() => {}) };
  };
  return motions;
};
const loading = () => host.querySelector(".ui-list-group:has(.skeleton)");
const load = async () => {
  answer();
  await settle(() => expect(loading()).toBeNull());
};
const button = (label) =>
  [...host.querySelectorAll("button")].find((el) => el.textContent.includes(label));
const type = (input, value) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });

const PROVIDERS = { component: ProvidersWorkbench };
const WEB_SEARCH = { component: MediaWorkbench, search: "kind=webSearch" };
const POOLS = { component: ProxyPoolsWorkbench };
const PIPELINES = { component: PipelinesWorkbench };
const QUOTA = { component: QuotaPage, props: { initial: null } };

describe("a workbench list that loads", () => {
  it.each([
    ["Providers", PROVIDERS],
    ["Media Providers", WEB_SEARCH],
    ["Proxy Pools", POOLS],
    ["Request Pipelines", PIPELINES],
    ["Quota", QUOTA],
  ])("has its Overview row from the start in %s", async (_name, page) => {
    await open(page);
    const overview = button("Overview");
    expect(overview.nextElementSibling).toBe(loading());
    await load();
    expect(button("Overview")).toBe(overview);
    await act(async () => overview.click());
    await settle(() =>
      expect(host.querySelector("[data-detail-pane] [aria-label^=Back]")).not.toBeNull(),
    );
  });
});

describe("the add row", () => {
  it.each([
    ["Media Providers", WEB_SEARCH, "Add web search combo"],
    ["Proxy Pools", POOLS, "Add proxy pool"],
    ["Request Pipelines", PIPELINES, "Add pipeline"],
  ])("is away while a search is typed in %s", async (_name, page, label) => {
    await open(page);
    await load();
    expect(button(label)).toBeDefined();
    const search = host.querySelector("input");
    await type(search, "nothing like it");
    expect(button(label)).toBeUndefined();
    expect(host.textContent).toContain("nothing like it");
    await type(search, "");
    expect(button(label)).toBeDefined();
  });

  it("stands between Combos and Available in Web search", async () => {
    await open(WEB_SEARCH);
    await load();
    const { previousElementSibling, nextElementSibling } = button("Add web search combo");
    expect(previousElementSibling.querySelector("h3").textContent).toContain("Combos");
    expect(nextElementSibling.querySelector("h3").textContent).toContain("Available");
  });
});

describe("renaming a pipeline", () => {
  it("keeps its detail open until the new address arrives", async () => {
    await open({ ...PIPELINES, search: "pipeline=trim" });
    await load();
    const nameField = () => host.querySelector("[data-detail-pane] input");
    let arrive;
    arrival = new Promise((resolve) => (arrive = resolve));
    await type(nameField(), "shorten");
    await act(async () => nameField().dispatchEvent(new FocusEvent("focusout", { bubbles: true })));
    expect(nameField()?.value).toBe("shorten");
    expect(host.querySelector("[data-id=shorten]")).not.toBeNull();
    const description = () => host.querySelector("[data-detail-pane] [placeholder^='What is']");
    await type(description(), "Drops old logs");
    arrive();
    await settle(() => expect(address()).toBe("pipeline=shorten"));
    expect(nameField()?.value).toBe("shorten");
    expect(description().value).toBe("Drops old logs");
    expect(host.querySelector("[data-id=trim]")).toBeNull();
  });
});

describe("a combo opened by its address", () => {
  it("adds no motion of its own when it loads before the providers", async () => {
    const detailMotions = recordDetailMotions();
    held.add("/api/providers");
    await open({ ...WEB_SEARCH, search: "kind=webSearch&combo=c1" });
    answer();
    await settle(() => expect(host.querySelector("[data-detail-pane] input")).not.toBeNull());
    expect(loading()).not.toBeNull();
    answerHeld();
    await settle(() => expect(loading()).toBeNull());
    expect(detailMotions).toEqual([]);
  });
});
