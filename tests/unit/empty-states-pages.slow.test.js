// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { McpMarketplace } from "@/app/(dashboard)/dashboard/cli-tools/connect/McpMarketplace";
import { ConsoleLog } from "@/app/(dashboard)/dashboard/console-log/ConsoleLog";
import { MediaWorkbench } from "@/app/(dashboard)/dashboard/media-providers/workbench/MediaWorkbench";
import CustomConfigCard from "@/app/(dashboard)/dashboard/providers/[id]/CustomConfigCard";
import ProviderManager from "@/app/(dashboard)/dashboard/providers/[id]/ProviderManager";
import { ProvidersWorkbench } from "@/app/(dashboard)/dashboard/providers/workbench/ProvidersWorkbench";
import { useNotificationStore } from "@/store/notificationStore";
import { FrameSlotsProvider, useFrameSlots } from "@/ui/frame/slots";
import { STATUS } from "@/ui/status";

const location = vi.hoisted(() => {
  const listeners = new Set();
  return {
    search: "",
    go: (href) => {
      location.search = href.split("?")[1] ?? "";
      for (const listener of listeners) listener();
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
});

vi.mock("next/navigation", async () => {
  const { useMemo, useSyncExternalStore } = await import("react");
  const router = { replace: location.go, push: location.go };
  return {
    useRouter: () => router,
    usePathname: () => "/dashboard",
    useSearchParams: () => {
      const search = useSyncExternalStore(location.subscribe, () => location.search);
      return useMemo(() => new URLSearchParams(search), [search]);
    },
  };
});

vi.mock("@/app/(dashboard)/dashboard/providers/model", async (original) => {
  const model = await original();
  return {
    ...model,
    buildProviders: (...args) => model.buildProviders(...args).filter((p) => !p.noAuth),
  };
});

vi.mock("@/shared/components", async (original) => ({
  ...(await original()),
  ModelSelectModal: ({ title }) => React.createElement("div", { role: "dialog" }, title),
}));

const h = React.createElement;
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;
let stream;

beforeEach(() => {
  vi.stubGlobal(
    "EventSource",
    class extends EventTarget {
      static CLOSED = 2;
      readyState = 0;
      constructor() {
        super();
        stream = this;
      }
      close() {}
    },
  );
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
  location.search = "";
  useNotificationStore.getState().clearAll();
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.unstubAllGlobals();
});

const render = (el) => act(async () => root.render(h(FrameSlotsProvider, null, el)));
const topBar = () => host.querySelector("header");
const TopBar = () => h("header", { ref: useFrameSlots().setCenter });
const settle = (check) =>
  vi.waitFor(async () => {
    await act(() => new Promise((resolve) => setTimeout(resolve)));
    check();
  });
const button = (label, within = document) =>
  [...within.querySelectorAll("button")].find((b) => b.textContent.includes(label));
const buttons = (label) =>
  [...host.querySelectorAll("button")].filter((b) => b.textContent.includes(label));
const toasts = () => useNotificationStore.getState().notifications.map((n) => n.message);
const click = (el) => act(async () => el.click());
const type = (input, value) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
const emptyState = (title) => {
  const heading = [...host.querySelectorAll("h3")].find((el) => el.textContent === title);
  return heading?.parentElement;
};
const serve = (routes) =>
  vi.stubGlobal("fetch", async (url, init) => {
    const path = String(url).split("?")[0];
    const reply = routes[`${init?.method ?? "GET"} ${path}`];
    if (reply === 500) return new Response("{}", { status: 500 });
    const body = typeof reply === "function" ? await reply(init) : reply;
    return new Response(JSON.stringify(body ?? {}));
  });

describe("Console Log", () => {
  const send = (message) => act(async () => stream.onmessage({ data: JSON.stringify(message) }));
  const log = () => host.querySelector("[role=log]");

  beforeEach(() => render(h(React.Fragment, null, h(TopBar), h(ConsoleLog))));

  it("reconnects only after it has been connected", async () => {
    const shows = (label, status) => {
      expect(topBar().textContent).toContain(label);
      expect(topBar().querySelector(`.${STATUS[status].dot}`)).not.toBeNull();
    };
    shows("Connecting…", "pending");
    await act(async () => stream.onerror());
    shows("Connecting…", "pending");
    await act(async () => stream.onopen());
    shows("Live", "ok");
    await act(async () => stream.onerror());
    shows("Reconnecting…", "error");
  });

  it("shows it is connecting, then that nothing is logged yet", async () => {
    expect(log().textContent).toBe("Connecting to the server…");
    expect(log().querySelector(`.${STATUS.pending.dot}`)).not.toBeNull();

    await act(async () => stream.onopen());
    expect(emptyState("Nothing logged yet").textContent).toContain(
      "Lines appear here as the server writes them.",
    );
  });

  it("names the level and the search that hide every line, and clears both", async () => {
    await act(async () => stream.onopen());
    await send({ type: "init", logs: ["listening on 20127"] });

    await click(button("Problems"));
    expect(emptyState("No matching lines").textContent).toContain("Showing Problems only.");

    await type(host.querySelector("input[aria-label='Filter lines']"), "gpt-9");
    expect(emptyState("No matching lines").textContent).toContain(
      "Showing Problems and “gpt-9” only.",
    );

    await click(button("All"));
    expect(emptyState("No matching lines").textContent).toContain("Showing “gpt-9” only.");

    await click(button("Problems"));
    await click(button("Clear filter"));
    expect(log().textContent).toBe("listening on 20127");
    expect(host.querySelector("input[aria-label='Filter lines']").value).toBe("");
  });

  it("holds still while scrolled up, and follows again after a jump to the latest line", async () => {
    const contentHeight = (height) =>
      Object.defineProperty(log(), "scrollHeight", { value: height, configurable: true });
    await act(async () => stream.onopen());
    contentHeight(500);
    await send({ type: "init", logs: ["first"] });
    expect(log().scrollTop).toBe(500);
    expect(button("Jump to latest")).toBeUndefined();

    log().scrollTop = 0;
    await act(async () => log().dispatchEvent(new Event("scroll")));
    contentHeight(600);
    await send({ type: "line", line: "second" });
    expect(log().scrollTop).toBe(0);
    expect(button("Jump to latest").textContent).toContain("1 new line · Jump to latest");

    await click(button("Jump to latest"));
    expect(log().scrollTop).toBe(600);
    expect(button("Jump to latest")).toBeUndefined();

    contentHeight(700);
    await send({ type: "line", line: "third" });
    expect(log().scrollTop).toBe(700);
  });
});

describe("Providers", () => {
  it("says none is in use, and quotes a search only when one is typed", async () => {
    serve({});
    await render(h(ProvidersWorkbench));
    await settle(() => expect(host.textContent).toContain("No providers in use yet."));
    expect(host.textContent).not.toContain("Nothing matches");

    await type(host.querySelector("input"), "zzz");
    expect(host.textContent).toContain("Nothing matches “zzz”.");
    expect(host.textContent).not.toContain("No providers in use yet.");
  });

  it("opens the list on every provider from the phone's overview", async () => {
    serve({});
    location.search = "view=overview";
    await render(h(ProvidersWorkbench));
    await settle(() => expect(emptyState("Nothing is routing yet")).toBeTruthy());
    expect(host.querySelector('[data-id="openai"]')).toBeNull();

    await click(button("Connect a provider", emptyState("Nothing is routing yet")));
    expect(host.querySelector('[data-id="openai"]')).not.toBeNull();
    expect(location.search).toBe("");
  });
});

describe("a first load that is still running", () => {
  const account = {
    id: "c1",
    provider: "openai",
    name: "Work",
    authType: "apikey",
    isActive: true,
    testStatus: "active",
  };

  it.each([
    [
      "Providers",
      ProvidersWorkbench,
      ["live", "accounts healthy", "failing", "free, no-auth"],
      ["1live", "1of 1 accounts healthy", "0failing", "0free, no-auth"],
    ],
    [
      "Media Providers",
      MediaWorkbench,
      ["embeddings providers live", "failing"],
      ["1embeddings providers live", "0failing"],
    ],
  ])("on %s counts nothing until it ends", async (_, Page, unknown, known) => {
    let answer;
    const answered = new Promise((resolve) => {
      answer = resolve;
    });
    serve({ "GET /api/providers": () => answered.then(() => ({ connections: [account] })) });
    location.search = "kind=embedding";
    await render(h(React.Fragment, null, h(TopBar), h(Page)));
    const counts = () => {
      const spoken = topBar().cloneNode(true);
      for (const hidden of spoken.querySelectorAll("[aria-hidden=true]")) hidden.remove();
      return spoken.textContent;
    };
    const scopes = () =>
      [...host.querySelectorAll("[role=radio]")].map((el) => el.textContent).join();
    await settle(() =>
      expect(counts()).toBe(`${unknown.map((u) => `Not available${u}`).join("")} Reconnecting`),
    );
    expect(scopes()).not.toMatch(/\d/);

    answer();
    await settle(() => expect(counts()).toBe(`${known.join("")} Reconnecting`));
    if (Page === ProvidersWorkbench) expect(scopes()).toMatch(/In use · 1,All · \d+/);
  });
});

describe("a first load that fails", () => {
  const PROVIDERS = "Couldn't load your providers";
  const COMBOS = "Couldn't load your combos";
  const account = { id: "c1", provider: "openai", name: "Work", authType: "apikey" };
  const working = () => ({
    "GET /api/providers": { connections: [account] },
    "GET /api/combos": { combos: [{ id: "k1", name: "my-search", kind: "webSearch", models: [] }] },
  });
  const CLAIMS_NOTHING_IS_THERE =
    /Nothing is routing yet|No providers in use yet|No combos yet|no longer exists/;

  it.each([
    ["Providers", ProvidersWorkbench, "", "GET /api/providers", PROVIDERS, "OpenAI"],
    ["Providers", ProvidersWorkbench, "", "GET /api/provider-nodes", PROVIDERS, "OpenAI"],
    ["Media", MediaWorkbench, "kind=webSearch", "GET /api/providers", PROVIDERS, "my-search"],
    ["Media", MediaWorkbench, "kind=webSearch", "GET /api/combos", COMBOS, "my-search"],
    ["Media", MediaWorkbench, "combo=k1", "GET /api/combos", COMBOS, "my-search"],
  ])("on %s offers Retry, which loads it", async (_, Page, search, broken, title, loaded) => {
    const routes = { ...working(), [broken]: 500 };
    serve(routes);
    location.search = search;
    await render(h(Page));
    await settle(() => expect(emptyState(title)).toBeTruthy());
    expect(emptyState(title).textContent).toContain("The server didn’t answer.");
    expect(host.textContent).not.toMatch(CLAIMS_NOTHING_IS_THERE);

    await click(button("Retry"));
    await settle(() => expect(button("Retry").getAttribute("aria-busy")).not.toBe("true"));
    expect(emptyState(title)).toBeTruthy();
    expect(toasts()).toEqual([]);

    Object.assign(routes, { "GET /api/provider-nodes": {} }, working());
    await click(button("Retry"));
    await settle(() => expect(emptyState(title)).toBeUndefined());
    expect(host.textContent).toContain(loaded);
  });

  it.each([
    ["Providers", "p=openai", ProvidersWorkbench, "GET /api/providers", PROVIDERS],
    ["Media", "kind=webSearch&provider=openai", MediaWorkbench, "GET /api/providers", PROVIDERS],
    ["Media", "kind=webSearch&combo=k1", MediaWorkbench, "GET /api/combos", COMBOS],
  ])("on %s ignores the list's keys (%s)", async (_, search, Page, broken, title) => {
    serve({ ...working(), [broken]: 500 });
    location.search = search;
    await render(h(Page));
    await settle(() => expect(emptyState(title)).toBeTruthy());

    const navigations = vi.fn();
    const stopWatching = location.subscribe(navigations);
    for (const key of ["Enter", "ArrowDown", "j", "Escape"])
      await act(async () =>
        button("Retry").dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })),
      );
    stopWatching();
    expect(navigations).not.toHaveBeenCalled();
  });

  it("raises no toast when a Retry for the providers also finds the combos down", async () => {
    const routes = { ...working(), "GET /api/providers": 500 };
    serve(routes);
    location.search = "kind=webSearch";
    await render(h(MediaWorkbench));
    await settle(() => expect(emptyState(PROVIDERS)).toBeTruthy());

    routes["GET /api/combos"] = 500;
    await click(button("Retry"));
    await settle(() => expect(button("Retry").getAttribute("aria-busy")).not.toBe("true"));
    expect(toasts()).toEqual([]);
  });

  it("opens a new combo once the list loads, and never calls it gone before", async () => {
    const routes = { ...working(), "POST /api/combos": { id: "k2" } };
    serve(routes);
    location.search = "kind=webSearch";
    await render(h(MediaWorkbench));
    await settle(() => expect(host.querySelector('[data-id="c:k1"]')).not.toBeNull());

    routes["GET /api/combos"] = 500;
    await click(button("New"));
    await settle(() => expect(emptyState(COMBOS)).toBeTruthy());
    expect(location.search).toContain("combo=k2");
    expect(host.querySelector('[data-id="c:k1"]')).not.toBeNull();
    expect(host.textContent).not.toMatch(CLAIMS_NOTHING_IS_THERE);
    expect(toasts()).toEqual(["Couldn't load combos: HTTP 500"]);

    const { combos } = working()["GET /api/combos"];
    const created = { id: "k2", name: "search-combo", kind: "webSearch", models: [] };
    routes["GET /api/combos"] = { combos: [...combos, created] };
    await click(button("Retry"));
    await settle(() => expect(host.querySelector("h1")?.textContent).toBe("search-combo"));
    expect(emptyState(COMBOS)).toBeUndefined();
  });

  it("opens a new combo while the first load never answers", async () => {
    const created = { id: "k2", name: "search-combo", kind: "webSearch", models: [] };
    const routes = {
      ...working(),
      "GET /api/combos": () => new Promise(() => {}),
      "POST /api/combos": () => {
        routes["GET /api/combos"] = { combos: [created] };
        return { id: "k2" };
      },
    };
    serve(routes);
    location.search = "kind=webSearch";
    await render(h(MediaWorkbench));
    await settle(() => expect(host.querySelector(".ui-list-group .skeleton")).not.toBeNull());

    await click(button("New"));
    await settle(() => expect(host.querySelector("h1")?.textContent).toBe("search-combo"));
  });

  it("opens a new combo from its own reload while a later one is still running", async () => {
    const routes = { ...working(), "POST /api/combos": { id: "k2" } };
    serve(routes);
    location.search = "kind=webSearch";
    await render(h(MediaWorkbench));
    await settle(() => expect(host.querySelector('[data-id="c:k1"]')).not.toBeNull());

    const answers = [];
    routes["GET /api/combos"] = () => new Promise((resolve) => answers.push(resolve));
    await click(button("New"));
    await settle(() => expect(answers).toHaveLength(1));
    await click(button("New"));
    await settle(() => expect(answers).toHaveLength(2));

    const created = { id: "k2", name: "search-combo", kind: "webSearch", models: [] };
    await act(async () => answers[0]({ combos: [created] }));
    await settle(() => expect(location.search).toContain("combo=k2"));
    expect(host.querySelector("h1")?.textContent).toBe("search-combo");
    expect(host.textContent).not.toMatch(CLAIMS_NOTHING_IS_THERE);
  });

  it("ignores the older answer of a slow Retry that left before a new combo", async () => {
    const routes = { ...working(), "POST /api/combos": { id: "k2" }, "GET /api/combos": 500 };
    serve({ ...routes, ...working() });
    location.search = "kind=webSearch";
    await render(h(MediaWorkbench));
    await settle(() => expect(host.querySelector('[data-id="c:k1"]')).not.toBeNull());
    serve(routes);
    await click(button("New"));
    await settle(() => expect(emptyState(COMBOS)).toBeTruthy());

    const olderList = working()["GET /api/combos"];
    let answerRetry;
    routes["GET /api/combos"] = () => new Promise((resolve) => (answerRetry = resolve));
    routes["POST /api/combos"] = { id: "k3" };
    await click(button("Retry"));
    await settle(() => expect(answerRetry).toBeTruthy());
    routes["GET /api/combos"] = 500;
    await click(button("New"));
    await settle(() => expect(location.search).toContain("combo=k3"));
    await act(async () => answerRetry(olderList));
    await settle(() => expect(emptyState(COMBOS)).toBeTruthy());
    expect(host.textContent).not.toMatch(CLAIMS_NOTHING_IS_THERE);
  });

  it("opens a new custom embedding once the providers load, and never calls it missing before", async () => {
    const node = { id: "voyage-1", type: "custom-embedding", name: "Voyage", prefix: "voyage" };
    const routes = { ...working(), "POST /api/provider-nodes": { node } };
    serve(routes);
    location.search = "kind=embedding";
    await render(h(MediaWorkbench));
    await settle(() => expect(button("Add custom embedding")).toBeTruthy());

    await click(button("Add custom embedding"));
    await type(document.querySelector("input[placeholder='Voyage AI']"), node.name);
    await type(document.querySelector("input[placeholder='voyage']"), node.prefix);
    routes["GET /api/provider-nodes"] = 500;
    await click(button("Create"));
    await settle(() => expect(emptyState(PROVIDERS)).toBeTruthy());
    expect(location.search).toContain("provider=voyage-1");
    expect(host.querySelector('[data-id="p:openai"]')).not.toBeNull();
    expect(host.textContent).not.toContain("No Embedding provider");

    routes["GET /api/provider-nodes"] = { nodes: [node] };
    await click(button("Retry"));
    await settle(() => expect(host.querySelector("h1")?.textContent).toBe("Voyage"));
    expect(emptyState(PROVIDERS)).toBeUndefined();
  });

  it("keeps the providers on screen when a later refresh fails", async () => {
    const routes = working();
    serve(routes);
    await render(h(ProvidersWorkbench));
    await settle(() => expect(host.querySelector('[data-id="openai"]')).not.toBeNull());

    const refused = vi.fn(() => {
      throw new Error("offline");
    });
    routes["GET /api/providers"] = refused;
    await act(async () => stream.dispatchEvent(new Event("providers")));
    await settle(() => expect(refused).toHaveBeenCalled());
    expect(host.querySelector('[data-id="openai"]')).not.toBeNull();
    expect(emptyState(PROVIDERS)).toBeUndefined();
  });

  it("leaves a media kind without combos usable when only the combos fail", async () => {
    serve({ ...working(), "GET /api/combos": 500 });
    location.search = "kind=embedding";
    await render(h(MediaWorkbench));
    await settle(() => expect(host.querySelector("h1")?.textContent).toMatch(/embedding/i));
    expect(emptyState(COMBOS)).toBeUndefined();
  });
});

describe("Provider accounts", () => {
  const account = { id: "c1", provider: "openai", name: "Work", authType: "apikey" };

  it("says a provider isn't connected and names both ways to connect", async () => {
    serve({ "GET /api/providers": { connections: [] } });
    await render(h(ProviderManager, { providerId: "xai", embedded: true }));
    await settle(() => expect(emptyState("Not connected yet")).toBeTruthy());
    expect(emptyState("Not connected yet").textContent).toMatch(/Choose .+ or .+\./);
  });

  it("names the account under test with the running mark", async () => {
    serve({
      "GET /api/providers": { connections: [account] },
      "POST /api/providers/c1/test": () => new Promise(() => {}),
    });
    await render(h(ProviderManager, { providerId: "openai", embedded: true }));
    await settle(() => expect(button("Test one by one")).toBeTruthy());
    await click(button("Test one by one"));

    const running = [...host.querySelectorAll("p")].find((p) => p.textContent === "Testing Work");
    expect(running.querySelector(`.${STATUS.pending.dot}`)).not.toBeNull();
  });
});

describe("Custom headers", () => {
  it("keeps an unsaved edit while the panel is closed, and saves it", async () => {
    const save = vi.fn(async () => ({}));
    serve({
      "GET /api/providers/demo/overrides": { builtinHeaders: { "X-App": "regent" } },
      "PUT /api/providers/demo/overrides": save,
    });
    await render(h(CustomConfigCard, { providerId: "demo" }));
    const header = button("Custom headers");
    const value = () => host.querySelector("input[aria-label='Header value']");
    expect(value().closest("[inert]")).not.toBeNull();

    await click(header);
    expect(value().closest("[inert]")).toBeNull();
    await type(value(), "mine");
    await click(header);
    await click(header);
    expect(value().value).toBe("mine");
    expect(header.textContent).not.toContain("active");

    await click(button("Save"));
    expect(JSON.parse(save.mock.calls[0][0].body)).toEqual({ headers: { "X-App": "mine" } });
    expect(header.textContent).toContain("active");

    await click(button("Reset"));
    expect(value().value).toBe("regent");
  });
});

describe("Media Providers", () => {
  it("offers one button for the first combo, then one for its first provider", async () => {
    const combos = [];
    let answer;
    const answered = new Promise((resolve) => {
      answer = resolve;
    });
    serve({
      "GET /api/combos": () => answered.then(() => ({ combos })),
      "POST /api/combos": ({ body }) => {
        combos.push({ id: "k1", ...JSON.parse(body) });
        return { id: "k1" };
      },
    });
    location.search = "kind=webSearch";
    await render(h(MediaWorkbench));
    await settle(() => expect(host.querySelector(".ui-list-group .skeleton")).not.toBeNull());
    expect(emptyState("No combos yet")).toBeUndefined();

    answer();
    await settle(() => expect(emptyState("No combos yet")).toBeTruthy());
    expect(emptyState("No combos yet").textContent).toContain("A combo tries several");
    expect(buttons("New combo")).toHaveLength(1);

    await click(button("New combo"));
    await settle(() => expect(emptyState("No providers yet")).toBeTruthy());
    expect(buttons("Add provider")).toHaveLength(1);

    await click(button("Add provider"));
    expect(host.querySelector("[role=dialog]").textContent).toContain("Add");
  });

  it.each([
    ["combo=gone", "This combo no longer exists"],
    ["provider=gone", "No Web Search provider “gone”"],
  ])("says what a dead link pointed at (%s)", async (search, title) => {
    serve({ "GET /api/combos": { combos: [] } });
    location.search = `kind=webSearch&${search}`;
    await render(h(MediaWorkbench));
    await settle(() => expect(emptyState(title)).toBeTruthy());
    expect(emptyState(title).textContent).toContain("Pick another from the list.");
  });
});

describe("MCP marketplace", () => {
  const open = async (registry) => {
    serve({ "GET /api/cli-tools/cowork-mcp-registry": registry });
    await render(h(McpMarketplace, { open: true, onClose() {}, onAdd() {} }));
  };
  const server = (oauth) => ({ name: "notes", title: "Notes", url: "https://mcp.test", oauth });

  it("says when the registry is empty", async () => {
    await open({ servers: [] });
    await settle(() =>
      expect(document.body.textContent).toContain("The registry has no servers right now."),
    );
  });

  it("doesn't call the registry empty when it couldn't load", async () => {
    await open({ error: "Registry unreachable" });
    await settle(() => expect(document.body.textContent).toContain("Registry unreachable"));
    expect(document.body.textContent).not.toMatch(/The registry has no servers|No servers/);
  });

  it.each([
    [false, "OAuth", "No servers need OAuth."],
    [true, "Authless", "No servers work without sign-in."],
  ])("names the filter or the search that hides every server", async (oauth, filter, line) => {
    await open({ servers: [server(oauth)] });
    await settle(() => expect(document.body.textContent).toContain("Notes"));
    const choice = [...document.querySelectorAll("button, [role=radio]")].find(
      (el) => el.textContent === filter,
    );
    await click(choice);
    expect(document.body.textContent).toContain(line);

    await type(document.querySelector("input[aria-label='Search MCP servers']"), "zzz");
    expect(document.body.textContent).toContain("Nothing matches “zzz”.");
    expect(document.body.textContent).not.toContain(line);
  });
});
