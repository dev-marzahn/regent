// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const nav = vi.hoisted(() => ({ params: "", router: { push: vi.fn(), replace: vi.fn() } }));

vi.mock("next/navigation", () => ({
  useRouter: () => nav.router,
  usePathname: () => "/dashboard",
  useSearchParams: () => new URLSearchParams(nav.params),
}));
const listQuotaConnections = vi.hoisted(() => vi.fn());
vi.mock("@/lib/quotaConnections", () => ({ listQuotaConnections }));
vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { CombosWorkbench } =
  await import("@/app/(dashboard)/dashboard/combos/workbench/CombosWorkbench");
const { ProxyPoolsWorkbench } =
  await import("@/app/(dashboard)/dashboard/proxy-pools/workbench/ProxyPoolsWorkbench");
const { QuotaPage } = await import("@/app/(dashboard)/dashboard/quota/workbench/QuotaPage");
const { LiveTraffic } = await import("@/app/(dashboard)/dashboard/usage/live/LiveTraffic");
const { default: QuotaRoute } = await import("@/app/(dashboard)/dashboard/quota/page");
const { FrameSlotsProvider } = await import("@/ui/frame/slots");
const { useNotificationStore } = await import("@/store/notificationStore");

const MODEL = "openai/gpt-demo";
const COMBO = { id: "c1", name: "demo-combo", kind: "llm", models: [MODEL] };
const POOL = {
  id: "p1",
  name: "Berlin",
  proxyUrl: "http://proxy.test:8080",
  isActive: true,
  testStatus: "active",
};
const ACCOUNT = { id: "a1", provider: "codex", authType: "oauth", name: "Demo", isActive: true };
const REQUEST = { id: "r1", model: MODEL, provider: "openai", status: "ok" };

const MODEL_PICKER_SOURCES = [
  "/api/providers",
  "/api/provider-nodes",
  "/api/models/custom",
  "/api/models/disabled",
];

const NOTHING_STORED = { combos: [], pools: [], accounts: [], requests: [] };
const STORED = { combos: [COMBO], pools: [POOL], accounts: [ACCOUNT], requests: [REQUEST] };

let server;
let streams;
let container;
let root;

class FakeEventSource {
  constructor() {
    streams.push(this);
  }
  close() {
    streams = streams.filter((s) => s !== this);
  }
}

function answer(url, method) {
  const { pathname, searchParams } = new URL(url, "http://localhost");
  if (method !== "GET") return { ok: true };
  if (pathname === "/api/combos") return { combos: server.stored.combos };
  if (pathname === "/api/combos/readiness") return { steps: {} };
  if (MODEL_PICKER_SOURCES.includes(pathname)) return {};
  if (pathname === "/api/settings") return server.settings;
  if (pathname === "/api/proxy-pools") return { proxyPools: server.stored.pools };
  if (pathname === "/api/providers/client") return { connections: server.stored.accounts };
  if (pathname === "/api/usage/stats") return { recentRequests: [], activeRequests: [] };
  if (pathname === "/api/usage/breakdown")
    return {
      totals: {},
      chart: [],
      keys: [{ key: "k1", name: "Demo key" }],
      models: [{ model: MODEL }, { model: "idle-model" }],
    };
  if (pathname === "/api/usage/request-details") {
    const model = searchParams.get("model");
    return {
      details: server.stored.requests.filter((r) => !model || r.model === model),
      pagination: { hasNext: server.hasOlder },
    };
  }
  if (pathname === `/api/usage/${ACCOUNT.id}`) return server.limits;
  throw new Error(`Unexpected request: ${method} ${url}`);
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.spyOn(console, "log").mockImplementation(() => {});
  localStorage.clear();
  nav.params = "";
  nav.router.push.mockClear();
  useNotificationStore.getState().clearAll();
  server = {
    state: "up",
    stored: STORED,
    settings: {},
    limits: { quotas: {} },
    hasOlder: false,
  };
  streams = [];
  vi.stubGlobal("EventSource", FakeEventSource);
  vi.stubGlobal("fetch", async (url, init) => {
    const method = init?.method ?? "GET";
    if (method === "GET" && server.state === "unreachable") throw new TypeError("Failed to fetch");
    if (method === "GET" && server.state === "erroring")
      return Response.json({ error: "Database error" }, { status: 500 });
    return Response.json(answer(url, method));
  });
  container = document.body.appendChild(document.createElement("div"));
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const settle = (ms = 0) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
const text = () => container.textContent;
const button = (label) =>
  [...document.querySelectorAll("button:not([data-req])")].find((b) =>
    b.textContent.includes(label),
  );
const click = async (label) => {
  await act(async () => button(label).click());
  await settle();
};
const pick = async (label) => {
  const option = [...container.querySelectorAll("[role=radio], [role=tab], button")].find((el) =>
    el.textContent.startsWith(label),
  );
  await act(async () => option.click());
  await settle();
};
const search = async (value) => {
  const input = container.querySelector("input");
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, value);
    input.dispatchEvent(new Event("input", { bubbles: true }));
  });
};
const open = async (page) => {
  await act(async () => root.render(h(FrameSlotsProvider, null, page)));
  await settle();
};

const combos = () => h(CombosWorkbench);
const pools = () => h(ProxyPoolsWorkbench);
const usage = () => h(LiveTraffic);
const quota = (initial = null) => h(QuotaPage, { initial });

const SAYS_NONE = /No (combos|proxy pools|accounts|requests)|\b0\b/;

const PAGES = [
  {
    name: "Combos",
    page: combos,
    failed: "Couldn't load your combos",
    params: `combo=${COMBO.name}`,
    content: MODEL,
    refresh: async () => {
      await act(async () => container.querySelector('[aria-label="Remove step"]').click());
      await settle();
    },
  },
  {
    name: "Proxy Pools",
    page: pools,
    failed: "Couldn't load your proxy pools",
    params: `pool=${POOL.id}`,
    content: POOL.proxyUrl,
    refresh: () => click("Test"),
  },
  {
    name: "Usage",
    page: usage,
    failed: "Couldn't load usage",
    content: MODEL,
    refresh: async () => {
      await act(async () => streams[0].onmessage({ data: "{}" }));
      await settle(1000);
    },
  },
  {
    name: "Quota",
    page: quota,
    failed: "Couldn't load your accounts",
    content: ACCOUNT.name,
    refresh: () => settle(60_000),
  },
];

describe.each(PAGES)("$name when loading fails", ({ page, failed, params, content, refresh }) => {
  it.each(["unreachable", "erroring"])(
    "says so while the server is %s, and Retry loads it once the server answers",
    async (state) => {
      server.state = state;
      await open(page());
      expect(text()).toContain(failed);
      expect(text()).not.toMatch(SAYS_NONE);

      await click("Retry");
      expect(text()).toContain(failed);

      server.state = "up";
      nav.params = params ?? "";
      await click("Retry");
      expect(text()).not.toContain(failed);
      expect(text()).toContain(content);
    },
  );

  it("keeps the loaded content when a later refresh fails", async () => {
    nav.params = params ?? "";
    await open(page());
    expect(text()).toContain(content);
    for (const state of ["erroring", "unreachable"]) {
      server.state = state;
      await refresh();
      expect(text()).toContain(content);
      expect(text()).not.toContain(failed);
    }
  });
});

describe("Retry brings back everything the first load missed", () => {
  it("reopens Usage's live stream", async () => {
    server.state = "erroring";
    await open(usage());
    streams[0].close();
    server.state = "up";
    await click("Retry");
    const activeRequests = [{ model: "streaming-model", provider: "openai", count: 1 }];
    await act(async () => streams[0].onmessage({ data: JSON.stringify({ activeRequests }) }));
    expect(text()).toContain("streaming-model");
  });

  it("doesn't take remembered accounts for the current list on Quota", async () => {
    await open(quota([ACCOUNT]));
    await settle(500);
    await act(async () => root.render(null));
    server.state = "unreachable";
    await open(quota());
    expect(text()).toContain("Couldn't load your accounts");
  });
});

describe("Quota when the server can't read its account list", () => {
  it("still opens, says so, and Retry loads the accounts", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    listQuotaConnections.mockRejectedValue(new Error("Database is locked"));
    server.state = "erroring";
    await open(await QuotaRoute());
    expect(text()).toContain("Couldn't load your accounts");
    server.state = "up";
    await click("Retry");
    expect(text()).toContain(ACCOUNT.name);
  });
});

describe("a page still loading", () => {
  it.each([
    ["Combos", combos],
    ["Proxy Pools", pools],
    ["Quota", quota],
    ["Usage", usage],
  ])("%s doesn't say there is nothing", async (_name, page) => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    await open(page());
    expect(text()).not.toMatch(SAYS_NONE);
  });

  it("Combos doesn't offer combos to pick", async () => {
    vi.stubGlobal("fetch", () => new Promise(() => {}));
    await open(combos());
    expect(container.querySelector("main").textContent).toMatch(/Loading combos…$/);
  });
});

describe("with nothing stored", () => {
  beforeEach(() => {
    server.stored = NOTHING_STORED;
  });

  it("Combos offers the first combo", async () => {
    await open(combos());
    expect(container.querySelector("main h3").textContent).toBe("No combos yet");
    await act(async () => container.querySelector("main button").click());
    expect(document.querySelector("[role=dialog]").textContent).toContain("New combo");
  });

  it("Proxy Pools offers the first pool", async () => {
    await open(pools());
    expect(container.querySelector("h3").textContent).toBe("No proxy pools yet");
    await act(async () => container.querySelector("main button").click());
    expect(document.querySelector("[role=dialog]")).not.toBeNull();
  });

  it("Quota leads to Providers", async () => {
    await open(quota([]));
    expect(text()).toContain("No accounts report quota yet");
    await click("Connect an account");
    expect(nav.router.push).toHaveBeenCalledWith("/dashboard/providers");
  });

  it("Usage says requests will appear", async () => {
    await open(usage());
    expect(container.querySelector("h3").textContent).toBe("No requests yet");
  });

  it("a combo without steps has one Add step button", async () => {
    server.stored = { ...NOTHING_STORED, combos: [{ ...COMBO, models: [] }] };
    nav.params = `combo=${COMBO.name}`;
    await open(combos());
    expect(text()).toContain("No steps yet");
    const addStep = [...container.querySelectorAll("button")].filter((b) =>
      b.textContent.includes("Add step"),
    );
    expect(addStep).toHaveLength(1);
    await act(async () => addStep[0].click());
    await settle();
    expect(document.querySelector("[role=dialog]").textContent).toContain(
      `Add steps to ${COMBO.name}`,
    );
  });
});

describe("a Quota link to something that is gone", () => {
  it.each(["account", "provider"])("says the %s isn't tracked any more", async (kind) => {
    nav.params = `${kind}=gone`;
    await open(quota([ACCOUNT]));
    const title = [...container.querySelectorAll("h3")].find(
      (h3) => h3.textContent === `This ${kind} isn't tracked any more`,
    );
    expect(title.parentElement.textContent).toContain("Pick another from the list.");
    expect(title.parentElement.querySelector("button")).toBeNull();
  });
});

describe("filters that hide everything", () => {
  it("Proxy Pools names the status and clears it", async () => {
    await open(pools());
    await pick("Disabled");
    expect(text()).toContain("No disabled proxy pools");
    expect(text()).toContain("Showing disabled pools only.");
    await click("Clear filter");
    expect(container.querySelector(`[aria-label="Select ${POOL.name}"]`)).not.toBeNull();
  });

  it("Usage clears Errors first and keeps the picked model", async () => {
    await open(usage());
    await click(MODEL);
    await pick("Errors");
    expect(text()).toContain("No failed requests");
    expect(text()).toContain(`Showing errors for ${MODEL}.`);
    await click("Clear filter");
    expect(container.querySelector(`[data-req="${REQUEST.id}"]`)).not.toBeNull();
    expect(text()).toContain(`Requests to ${MODEL}`);
  });

  it("Usage names a model the log doesn't hold and clears it", async () => {
    await open(usage());
    await click("idle-model");
    expect(text()).toContain("No logged requests to this model");
    expect(text()).toContain("Showing idle-model only.");
    await click("Clear filter");
    expect(container.querySelector(`[data-req="${REQUEST.id}"]`)).not.toBeNull();
  });

  it("Usage says so when clearing the model can't load, and Retry then shows every request", async () => {
    await open(usage());
    await click("idle-model");
    server.state = "erroring";
    await click("Clear filter");
    expect(text()).toContain("Couldn't load usage");
    expect(text()).not.toMatch(/No (logged )?requests|idle-model/);
    await click("Retry");
    expect(text()).toContain("Couldn't load usage");
    server.state = "up";
    await click("Retry");
    expect(container.querySelector(`[data-req="${REQUEST.id}"]`)).not.toBeNull();
  });
});

describe("a Usage selection that can't load", () => {
  it.each([
    ["model", () => click("idle-model"), () => click("idle-model")],
    ["key", () => click("Demo key"), () => click("Demo key")],
    ["period", () => pick("7d"), () => pick("Today")],
  ])(
    "doesn't show the old numbers under a new %s, and going back shows them",
    async (_name, choose, goBack) => {
      await open(usage());
      server.state = "unreachable";
      await choose();
      expect(text()).toContain("Couldn't load usage");
      expect(container.querySelector("[data-req]")).toBeNull();
      await goBack();
      expect(text()).not.toContain("Couldn't load usage");
      expect(container.querySelector(`[data-req="${REQUEST.id}"]`)).not.toBeNull();
    },
  );

  it("keeps Errors on through the failure", async () => {
    await open(usage());
    await pick("Errors");
    server.state = "erroring";
    await click("idle-model");
    server.state = "up";
    await click("Retry");
    expect(text()).toContain("Showing errors for idle-model.");
  });
});

describe("a failed load says so once", () => {
  const toasts = () => useNotificationStore.getState().notifications.map((n) => n.message);

  it("Combos raises no toast over its failed page", async () => {
    server.state = "erroring";
    await open(combos());
    await click("Retry");
    expect(toasts()).toEqual([]);
  });

  it("Combos raises a toast when its combos are on screen", async () => {
    nav.params = `combo=${COMBO.name}`;
    await open(combos());
    server.state = "erroring";
    await act(async () => container.querySelector('[aria-label="Remove step"]').click());
    await settle();
    expect(toasts()).toEqual(["Database error"]);
  });

  it("Usage raises a toast when older requests can't load", async () => {
    server.hasOlder = true;
    await open(usage());
    server.state = "unreachable";
    await click("Load older requests");
    expect(toasts()).toEqual(["Couldn't load older requests"]);
    expect(container.querySelector(`[data-req="${REQUEST.id}"]`)).not.toBeNull();
  });
});

describe("list panes", () => {
  it.each([
    ["Combos", combos],
    ["Proxy Pools", pools],
    ["Quota", () => quota([ACCOUNT])],
  ])("%s quotes a search that finds nothing", async (_name, page) => {
    await open(page());
    await search(" zzz ");
    expect(text()).toContain("Nothing matches “zzz”.");
  });

  it("Combos clears the search", async () => {
    await open(combos());
    await search("zzz");
    await click("Clear search");
    expect(container.querySelector(`[data-id="${COMBO.name}"]`)).not.toBeNull();
  });

  it.each([
    ["Running low", "No accounts are running low."],
    ["Turned off", "No accounts are turned off."],
  ])("Quota names the filter %s", async (filter, line) => {
    await open(quota([ACCOUNT]));
    await pick(filter);
    expect(text()).toContain(line);
  });

  it("Combos keeps its hint when there are combos", async () => {
    await open(combos());
    expect(container.querySelector("main .border-dashed").textContent).toContain("Pick one");
    await pick("Needs attention");
    expect(text()).toContain("Nothing needs attention.");
  });
});

describe("one Quota account that can't be read", () => {
  it.each(["unreachable", "erroring"])(
    "keeps its limits beside the error when a refresh finds the server %s",
    async (state) => {
      server.limits = { quotas: { session: { used: 10, total: 100, remaining: 90 } } };
      nav.params = `account=${ACCOUNT.id}`;
      await open(quota([ACCOUNT]));
      const pane = container.querySelector("main");
      expect(pane.textContent).toContain("90%");
      server.state = state;
      await click("Refresh");
      expect(pane.querySelector("[role=alert]").textContent).toContain(
        "Couldn't refresh this account's limits, so these may be out of date.",
      );
      expect(pane.textContent).toContain("90%");
    },
  );

  it("shows the provider's message, and Retry reads that account again", async () => {
    server.limits = { message: "Usage API is down" };
    nav.params = `account=${ACCOUNT.id}`;
    await open(quota([ACCOUNT]));
    const pane = container.querySelector("main");
    expect(pane.textContent).toContain("Couldn't read this account's limits");
    expect(pane.textContent).toContain("Usage API is down");
    server.limits = { quotas: { session: { used: 10, total: 100, remaining: 90 } } };
    await click("Retry");
    expect(pane.textContent).not.toContain("Couldn't read this account's limits");
  });
});
