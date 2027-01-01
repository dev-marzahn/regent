// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import { act, createElement as h, startTransition, use, useInsertionEffect, useState } from "react";
import { createRoot } from "react-dom/client";
import { AppRouterContext } from "next/dist/shared/lib/app-router-context.shared-runtime";
import {
  PathnameContext,
  SearchParamsContext,
} from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { CombosWorkbench } from "@/app/(dashboard)/dashboard/combos/workbench/CombosWorkbench";
import { MediaWorkbench } from "@/app/(dashboard)/dashboard/media-providers/workbench/MediaWorkbench";
import { ProvidersWorkbench } from "@/app/(dashboard)/dashboard/providers/workbench/ProvidersWorkbench";
import { ProxyPoolsWorkbench } from "@/app/(dashboard)/dashboard/proxy-pools/workbench/ProxyPoolsWorkbench";
import { QuotaPage } from "@/app/(dashboard)/dashboard/quota/workbench/QuotaPage";
import { PipelinesWorkbench } from "@/app/(dashboard)/dashboard/request-pipelines/workbench/PipelinesWorkbench";
import { FrameSlotsProvider } from "@/ui/frame/slots";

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
let replies;
let refusesChanges;
let failsAfterChange;
let failing;
let changeReply;

function answerChange(path, changeItem) {
  if (refusesChanges) return Response.json({ error: "Still in use" }, { status: 500 });
  const [, collection, id] = path.match(/^(.+)\/([^/]+)$/);
  const [[name, items]] = Object.entries(replies[collection]);
  replies[collection] = {
    [name]: items.flatMap((item) => (item.id === id ? changeItem(item) : item)),
  };
  failing = failsAfterChange;
  return Response.json(changeReply);
}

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
  replies = structuredClone(REPLIES);
  refusesChanges = false;
  failsAfterChange = false;
  failing = false;
  changeReply = {};
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const replyWhenAsked = structuredClone(replies[path] ?? {});
    await (held.has(path) ? heldAnswered : answered);
    if (init?.method === "DELETE") return answerChange(path, () => []);
    if (init?.method === "PUT")
      return answerChange(path, (item) => ({ ...item, ...JSON.parse(init.body) }));
    if (init?.method === "POST") {
      const created = { id: "created", ...JSON.parse(init.body) };
      Object.values(replies[path])[0].push(created);
      failing = failsAfterChange;
      return Response.json(created);
    }
    if (failing) return Response.json({ error: "Unavailable" }, { status: 500 });
    return Response.json(replyWhenAsked);
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete Element.prototype.animate;
  delete Element.prototype.getAnimations;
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
  const search = use(params);
  useInsertionEffect(
    () => window.happyDOM.setURL(`http://localhost:3000/dashboard?${search}`),
    [search],
  );
  const provided = [
    [AppRouterContext, router],
    [PathnameContext, "/dashboard"],
    [SearchParamsContext, search],
  ];
  return provided.reduce(
    (children, [context, value]) => h(context.Provider, { value }, children),
    h(
      FrameSlotsProvider,
      null,
      h("div", { "data-address": search }, h(page.component, page.props)),
    ),
  );
}

const open = (page) => {
  const firstParams = Promise.resolve(new URLSearchParams(page.search));
  return act(async () => root.render(h(RoutedLikeNext, { page, firstParams })));
};
const BUSY_MACHINE_ALLOWANCE_MS = 10_000;
const settle = (check) =>
  vi.waitFor(
    async () => {
      await act(() => new Promise((resolve) => setTimeout(resolve)));
      check();
    },
    { timeout: BUSY_MACHINE_ALLOWANCE_MS },
  );
const address = () => host.querySelector("[data-address]").dataset.address;
const recordDetailMotions = () => {
  const motions = [];
  Element.prototype.animate = function (frames) {
    if (this.matches("main")) motions.push(frames);
    return { finished: new Promise(() => {}), cancel() {} };
  };
  Element.prototype.getAnimations = () => [];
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

const COMBOS = {
  page: { component: CombosWorkbench },
  path: "/api/combos",
  reply: { combos: ["first", "second"].map((id) => ({ id, name: id, models: [] })) },
  search: "combo=second",
  emptied: "__vision",
};

const press = (el) =>
  act(async () => {
    el.focus();
    el.click();
  });
const inBody = (selector, label) =>
  [...document.querySelectorAll(selector)].find((el) => el.textContent.includes(label));
const more = () => host.querySelector("[data-detail-pane] [aria-label=More]");
const labelOf = (el) =>
  document.getElementById(el.getAttribute("aria-labelledby"))?.textContent ??
  el.getAttribute("aria-label");
const focused = () => document.activeElement.dataset.id ?? labelOf(document.activeElement);
const openItem = async ({ page, path, reply, search }) => {
  replies[path] = structuredClone(reply);
  await open({ ...page, search });
  await load();
};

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

describe("renaming a combo", () => {
  const rename = async (name) => {
    await press(more());
    await press(inBody("[role=menuitem]", "Rename"));
    await type(document.querySelector("[role=dialog] input"), name);
    await press(inBody("[role=dialog] button", "Rename"));
  };
  const title = () => host.querySelector("[data-detail-pane] h1").textContent;
  const selectedRow = () => host.querySelector("[data-id][aria-current]")?.dataset.id;

  it.each([
    ["the list reloads", false],
    ["the list can't be reloaded", true],
  ])("keeps it open and focused until the new address arrives when %s", async (_name, fails) => {
    await openItem(COMBOS);
    const moreBefore = more();
    failsAfterChange = fails;
    let arrive;
    arrival = new Promise((resolve) => (arrive = resolve));
    await rename("renamed");
    await settle(() => expect(document.querySelector("[role=dialog]")).toBeNull());
    expect([title(), selectedRow(), address()]).toEqual(["renamed", "renamed", "combo=second"]);
    expect(document.activeElement).toBe(moreBefore);
    arrive();
    await settle(() => expect(address()).toBe("combo=renamed"));
    expect([title(), selectedRow()]).toEqual(["renamed", "renamed"]);
    expect(document.activeElement).toBe(moreBefore);
  });

  it("keeps its own way of picking when the list can't be reloaded", async () => {
    replies["/api/settings"] = { comboStrategies: { second: { fallbackStrategy: "fusion" } } };
    await openItem(COMBOS);
    failsAfterChange = true;
    await rename("renamed");
    await settle(() => expect(title()).toBe("renamed"));
    expect(host.querySelector("[data-id=renamed]").textContent).toContain("Ask all");
  });

  it("plays at most one detail change", async () => {
    const detailMotions = recordDetailMotions();
    const detailChanges = () =>
      detailMotions.filter(({ translate }) => translate?.[1] === "0 0").length;
    await openItem(COMBOS);
    await press(host.querySelector("[data-id=first]"));
    await settle(() => expect(address()).toBe("combo=first"));
    expect(detailChanges()).toBe(1);
    detailMotions.length = 0;
    let arrive;
    arrival = new Promise((resolve) => (arrive = resolve));
    await rename("renamed");
    await settle(() => expect(title()).toBe("renamed"));
    arrive();
    await settle(() => expect(address()).toBe("combo=renamed"));
    expect(detailChanges()).toBeLessThanOrEqual(1);
  });

  describe("while the combos are slow to answer", () => {
    const letOldAnswersArrive = () => act(async () => answerHeld());

    it("keeps the new name of another combo after a delete", async () => {
      await openItem(COMBOS);
      held.add("/api/combos");
      await press(more());
      await press(inBody("[role=menuitem]", "Delete"));
      await press(inBody("[role=alertdialog] button", "Delete"));
      await settle(() => expect(replies["/api/combos"].combos).toHaveLength(1));
      await press(host.querySelector("[data-id=first]"));
      await settle(() => expect(title()).toBe("first"));
      await rename("renamed");
      await settle(() => expect(title()).toBe("renamed"));
      await letOldAnswersArrive();
      expect(host.querySelector("[data-id=renamed]")).not.toBeNull();
      expect(host.querySelector("[data-id=first]")).toBeNull();
    });

    it("keeps a way of picking chosen after the rename", async () => {
      replies["/api/combos/second/routing"] = { fallbackStrategy: "fusion" };
      await openItem(COMBOS);
      held.add("/api/combos");
      await rename("renamed");
      await settle(() => expect(title()).toBe("renamed"));
      await press(host.querySelector("[data-detail-pane] [role=radio][aria-label='Ask all']"));
      await letOldAnswersArrive();
      expect(host.querySelector("[data-id=renamed]").textContent).toContain("Ask all");
    });

    it("keeps the second of two renames", async () => {
      await openItem(COMBOS);
      const moreBefore = more();
      held.add("/api/combos");
      await rename("renamed");
      await settle(() => expect(title()).toBe("renamed"));
      held.delete("/api/combos");
      await rename("again");
      await settle(() => expect(address()).toBe("combo=again"));
      await letOldAnswersArrive();
      expect([title(), selectedRow()]).toEqual(["again", "again"]);
      expect(document.activeElement).toBe(moreBefore);
    });

    it("keeps the new name after a step was removed", async () => {
      const reply = structuredClone(COMBOS.reply);
      reply.combos[1].models = ["codex/demo-a", "codex/demo-b"];
      await openItem({ ...COMBOS, reply });
      held.add("/api/combos");
      await press(host.querySelector("[data-detail-pane] [aria-label^=Remove]"));
      await settle(() => expect(replies["/api/combos"].combos[1].models).toHaveLength(1));
      held.delete("/api/combos");
      await rename("renamed");
      await settle(() => expect(address()).toBe("combo=renamed"));
      await letOldAnswersArrive();
      expect([title(), selectedRow()]).toEqual(["renamed", "renamed"]);
      expect(host.querySelector("[data-id=renamed]").textContent).toContain("1 step");
    });
  });

  it("says which model the new name matches, and no longer the old name's", async () => {
    const reply = structuredClone(COMBOS.reply);
    reply.combos[1].shadows = "demo/second";
    await openItem({ ...COMBOS, reply });
    const detail = () => host.querySelector("[data-detail-pane]").textContent;
    expect(detail()).toContain("demo/second");
    failsAfterChange = true;
    await rename("renamed");
    await settle(() => expect(title()).toBe("renamed"));
    expect(detail()).not.toContain("Same name as the model");
    changeReply = { warning: { model: "demo/large" } };
    await rename("large");
    await settle(() => expect(title()).toBe("large"));
    expect(detail()).toContain("Same name as the model demo/large");
  });

  it("keeps the dialog open and the old name selected when the server refuses", async () => {
    await openItem(COMBOS);
    refusesChanges = true;
    await rename("renamed");
    await settle(() =>
      expect(document.querySelector("[role=dialog]").textContent).toContain("Still in use"),
    );
    expect([title(), selectedRow(), address()]).toEqual(["second", "second", "combo=second"]);
  });
});

describe("adding a combo", () => {
  it("opens it when the list can't be reloaded", async () => {
    await openItem(COMBOS);
    failsAfterChange = true;
    await press(button("Add combo"));
    await type(document.querySelector("[role=dialog] input"), "added");
    await press(inBody("[role=dialog] button", "Create"));
    await settle(() => expect(address()).toBe("combo=added"));
    expect(host.querySelector("[data-detail-pane] h1").textContent).toBe("added");
    expect(host.querySelector("[data-id][aria-current]").dataset.id).toBe("added");
  });
});

describe("focus after a delete", () => {
  const proxy = (id, name) => ({ id, name, proxyUrl: "http://proxy.test", isActive: true });
  const PROXY_POOLS = {
    page: POOLS,
    path: "/api/proxy-pools",
    reply: { proxyPools: [proxy("first", "Berlin"), proxy("second", "Paris")] },
    search: "pool=second",
    emptied: "Proxy Pools",
  };
  const REQUEST_PIPELINES = {
    page: PIPELINES,
    path: "/api/settings",
    reply: { requestPipelines: ["first", "second"].map((name) => ({ name, rules: [] })) },
    search: "pipeline=second",
    emptied: "Request Pipelines",
  };
  const ALL = [
    ["combo", COMBOS],
    ["proxy pool", PROXY_POOLS],
    ["pipeline", REQUEST_PIPELINES],
  ];

  const askToDelete = async () => {
    await press(more());
    await press(inBody("[role=menuitem]", "Delete"));
  };
  const answerConfirm = (label) => press(inBody("[role=alertdialog] button", label));
  const deleteOpenItem = async () => {
    await askToDelete();
    await answerConfirm("Delete");
    await settle(() => expect(more()).toBeNull());
  };

  it.each(ALL)("goes to the first row after a %s", async (_name, kind) => {
    await openItem(kind);
    await deleteOpenItem();
    expect(focused()).toBe("first");
  });

  it("goes to the first row when the combos can't be reloaded", async () => {
    await openItem(COMBOS);
    failsAfterChange = true;
    await deleteOpenItem();
    expect(host.querySelector("[data-id=second]")).toBeNull();
    expect(focused()).toBe("first");
  });

  it.each(ALL)("has a place to go after the last %s", async (_name, kind) => {
    const [[name, items]] = Object.entries(kind.reply);
    await openItem({ ...kind, reply: { [name]: items.slice(1) } });
    await deleteOpenItem();
    expect(focused()).toBe(kind.emptied);
  });

  it.each(ALL)("returns to the menu's button when a %s is kept", async (_name, kind) => {
    await openItem(kind);
    await askToDelete();
    await answerConfirm("Cancel");
    expect(focused()).toBe("More");
  });

  it.each([ALL[0], ALL[1]])("returns to the menu's button when a %s can't go", async (_n, kind) => {
    await openItem(kind);
    refusesChanges = true;
    await askToDelete();
    await answerConfirm("Delete");
    await settle(() => expect(document.querySelector("[role=alertdialog]")).toBeNull());
    expect(focused()).toBe("More");
  });

  it("stays in the search the reader moved to while the combo was deleted", async () => {
    await openItem(COMBOS);
    held.add("/api/combos/second");
    await askToDelete();
    await answerConfirm("Delete");
    host.querySelector("input").focus();
    answerHeld();
    await settle(() => expect(more()).toBeNull());
    expect(document.activeElement).toBe(host.querySelector("input"));
  });

  describe.each([
    [
      "media combo",
      {
        path: "/api/combos",
        reply: {
          combos: ["first", "second"].map((id) => ({
            id,
            name: id,
            kind: "webSearch",
            models: [],
          })),
        },
        search: "kind=webSearch&combo=second",
        deleteLabel: "Delete combo",
        rowId: "c:second",
      },
    ],
    [
      "custom media provider",
      {
        path: "/api/provider-nodes",
        reply: {
          nodes: ["first", "second"].map((id) => ({ id, name: id, type: "custom-embedding" })),
        },
        search: "kind=embedding&provider=second",
        deleteLabel: "Delete",
        rowId: "p:second",
      },
    ],
  ])("of a %s", (_name, { path, reply, search, deleteLabel, rowId }) => {
    const detail = () => host.querySelector("[data-detail-pane]");
    const deleteButton = () =>
      detail().querySelector(`[aria-label="${deleteLabel}"]`) ??
      [...detail().querySelectorAll("button")].find((el) => el.textContent.includes(deleteLabel));
    const openMediaItem = () =>
      openItem({ page: { component: MediaWorkbench }, path, reply, search });
    const row = () => host.querySelector(`[data-id="${rowId}"]`);
    const firstRow = () => host.querySelector("[data-id]");

    it("goes to the first row before the new address arrives, and stays there", async () => {
      await openMediaItem();
      let arrive;
      arrival = new Promise((resolve) => (arrive = resolve));
      await press(deleteButton());
      await answerConfirm("Delete");
      await settle(() => expect(row()).toBeNull());
      expect(document.activeElement).toBe(firstRow());
      expect(address()).toContain("second");
      arrive();
      await settle(() => expect(address()).not.toContain("second"));
      expect(document.activeElement).toBe(firstRow());
    });

    it("goes to the first row when the list can't be reloaded", async () => {
      await openMediaItem();
      failsAfterChange = true;
      await press(deleteButton());
      await answerConfirm("Delete");
      await settle(() => expect(address()).not.toContain("second"));
      expect(row()).toBeNull();
      expect(document.activeElement).toBe(firstRow());
    });

    it("returns to the delete button when it can't go", async () => {
      await openMediaItem();
      refusesChanges = true;
      await press(deleteButton());
      await answerConfirm("Delete");
      await settle(() => expect(document.querySelector("[role=alertdialog]")).toBeNull());
      expect(row()).not.toBeNull();
      expect(document.activeElement).toBe(deleteButton());
    });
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
