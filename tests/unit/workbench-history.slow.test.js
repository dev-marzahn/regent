// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import { act, createElement as h, useEffect } from "react";
import { RouterContext } from "next/dist/shared/lib/router-context.shared-runtime";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const session = await vi.hoisted(async () =>
  (await import("./helpers/sessionHistory.js")).createSessionHistory(),
);
vi.mock("next/navigation", () => session.nextNavigation);

const { CombosWorkbench } =
  await import("@/app/(dashboard)/dashboard/combos/workbench/CombosWorkbench");
const { CliToolsWorkbench } =
  await import("@/app/(dashboard)/dashboard/cli-tools/workbench/CliToolsWorkbench");
const { MediaWorkbench } =
  await import("@/app/(dashboard)/dashboard/media-providers/workbench/MediaWorkbench");
const { ProvidersWorkbench } =
  await import("@/app/(dashboard)/dashboard/providers/workbench/ProvidersWorkbench");
const { ProxyPoolsWorkbench } =
  await import("@/app/(dashboard)/dashboard/proxy-pools/workbench/ProxyPoolsWorkbench");
const { QuotaWorkbench } =
  await import("@/app/(dashboard)/dashboard/quota/workbench/QuotaWorkbench");
const { PipelinesWorkbench } =
  await import("@/app/(dashboard)/dashboard/request-pipelines/workbench/PipelinesWorkbench");
const { FrameSlotsProvider, useFrameSlots } = await import("@/ui/frame/slots");
const { useWorkbenchHistory } = await import("@/ui/useWorkbenchHistory");
const { clickedPage } = await import("./helpers/clickedPage.js");

const page = clickedPage();
const HOME = "/dashboard/usage";
const LIST = "/dashboard/things";
const trailBecomes = (...trail) => page.settle(() => expect(session.trail()).toEqual(trail));

describe("the address of a workbench", () => {
  const DETAIL_PARAMS = ["item", "view"];
  let goTo;
  let closeDeleted;
  function Things({ onReady }) {
    const workbenchHistory = useWorkbenchHistory(DETAIL_PARAMS);
    useEffect(() => onReady(workbenchHistory));
    return null;
  }
  const keepHistory = (workbenchHistory) => {
    goTo = (address) => act(() => workbenchHistory.goTo(address));
    closeDeleted = (...item) => act(() => workbenchHistory.closeDeleted(...item));
  };
  const from = async (...trail) => {
    session.visit(...trail);
    await page.render(h(Things, { onReady: keepHistory }));
  };

  it("adds one step for the first item and none for the next ones", async () => {
    await from(HOME, LIST);
    goTo(`${LIST}?item=a`);
    goTo(`${LIST}?item=b`);
    goTo(`${LIST}?item=c`);
    await trailBecomes(HOME, LIST, `${LIST}?item=c`);
  });

  it("adds no step for an item opened from the overview", async () => {
    await from(HOME, LIST);
    goTo(`${LIST}?view=overview`);
    goTo(`${LIST}?item=a`);
    await trailBecomes(HOME, LIST, `${LIST}?item=a`);
  });

  it("goes back to the list once when an item is closed three times at once", async () => {
    await from(HOME, LIST, `${LIST}?item=a`);
    goTo(LIST);
    goTo(LIST);
    goTo(LIST);
    await trailBecomes(HOME, LIST);
    await page.settle(() => {});
    expect(session.trail()).toEqual([HOME, LIST]);
  });

  it("keeps what changed in the address while the item was open", async () => {
    await from(HOME, `${LIST}?range=day`, `${LIST}?range=day&item=a`);
    goTo(`${LIST}?range=week&item=a`);
    goTo(`${LIST}?range=week`);
    await trailBecomes(HOME, `${LIST}?range=week`);
  });

  it.each([
    ["another page", [HOME]],
    ["another item", [HOME, `${LIST}?item=b`]],
    ["nothing", []],
  ])("shows the list in place of an item that has %s behind it", async (_name, behind) => {
    await from(...behind, `${LIST}?item=a`);
    goTo(LIST);
    await trailBecomes(...behind, LIST);
  });

  it("shows the list in place of the item in a browser without the Navigation API", async () => {
    await from(HOME, LIST, `${LIST}?item=a`);
    delete globalThis.navigation;
    goTo(LIST);
    await trailBecomes(HOME, LIST, LIST);
  });

  it("leaves the address alone when another step overtakes the way back", async () => {
    await from(HOME, LIST, `${LIST}?item=a`);
    const overtaken = Promise.reject(new DOMException("Overtaken", "AbortError"));
    const traverseTo = vi
      .spyOn(session.navigation, "traverseTo")
      .mockReturnValue({ committed: overtaken, finished: overtaken });
    goTo(`${LIST}?range=week`);
    await page.settle(() => expect(traverseTo).toHaveBeenCalled());
    expect(session.trail()).toEqual([HOME, LIST, `${LIST}?item=a`]);
  });

  it("keeps an item that is still on its way into the address when another one's delete finishes", async () => {
    await from(HOME, LIST, `${LIST}?item=a`);
    const replace = session.router.replace.bind(session.router);
    const arrivals = [];
    vi.spyOn(session.router, "replace").mockImplementation((address) =>
      arrivals.push(() => replace(address)),
    );
    goTo(`${LIST}?item=b`);
    closeDeleted("item", "a");
    await act(async () => arrivals.forEach((arrive) => arrive()));
    await page.settle(() => {});
    expect(session.trail()).toEqual([HOME, LIST, `${LIST}?item=b`]);
  });

  it("stays on the page the user left for when a delete finishes", async () => {
    await from(HOME, LIST, `${LIST}?item=a`);
    goTo(`${LIST}?item=a`);
    await page.render(null);
    session.visit(HOME);
    closeDeleted("item", "a");
    await page.settle(() => {});
    expect(session.trail()).toEqual([HOME]);
  });

  it("closes a deleted item that the browser's Forward has shown again", async () => {
    await from(HOME, LIST, `${LIST}?item=a`);
    goTo(LIST);
    await trailBecomes(HOME, LIST);
    await act(async () => session.router.push(`${LIST}?item=a`));
    closeDeleted("item", "a");
    await trailBecomes(HOME, LIST);
  });
});

const TopBar = () => h("header", { ref: useFrameSlots().setActions });
const renderWorkbench = (component, props) =>
  page.render(
    h(
      RouterContext.Provider,
      { value: session.router },
      h(FrameSlotsProvider, null, h(TopBar), h(component, props)),
    ),
  );
const row = (id) => document.querySelector(`[data-id="${id}"]`);
const rowShows = (id) => page.settle(() => expect(row(id)).not.toBeNull());
const pressKey = (key) =>
  act(async () =>
    document.body.dispatchEvent(new KeyboardEvent("keydown", { key, bubbles: true })),
  );
const panel = (text) =>
  [...document.querySelectorAll("[data-detail-pane] a")].find((el) =>
    el.textContent.includes(text),
  );
const pressOverviewRow = () =>
  page.press(document.querySelector("section button:not([data-id]).mb-3"));
const pressMenuItem = (text) =>
  page.press(
    [...document.querySelectorAll("[role=menuitem]")].find((el) => el.textContent.includes(text)),
  );
const focusLandsOn = (id) => page.settle(() => expect(document.activeElement).toBe(row(id)));
const confirmDelete = () => page.click("Delete", document.querySelector("[role=alertdialog]"));
const deleteFromMenu = async () => {
  await page.click("More");
  await pressMenuItem("Delete");
  await confirmDelete();
};

function holdDeleteAnswers() {
  const { promise: released, resolve: release } = Promise.withResolvers();
  const answer = fetch;
  vi.stubGlobal("fetch", async (url, init) => {
    if (init?.method === "DELETE") await released;
    return answer(url, init);
  });
  return () => act(async () => release());
}

function itClosesOnlyTheDeletedItem({
  list,
  overview,
  deleted,
  sendDelete,
  other,
  otherAddress,
  alsoAfter = [],
}) {
  it.each([
    ["another item was opened", () => page.press(row(other)), [HOME, list, otherAddress]],
    [
      "the overview was opened",
      async () => {
        await pressKey("Escape");
        await trailBecomes(HOME, list);
        await pressOverviewRow();
      },
      [HOME, list, overview],
    ],
    ...alsoAfter,
  ])("leaves the page alone when a delete finishes after %s", async (_name, meanwhile, trail) => {
    await page.press(row(deleted));
    const releaseAnswer = holdDeleteAnswers();
    await sendDelete();
    await meanwhile();
    await trailBecomes(...trail);
    await releaseAnswer();
    await page.settle(() => expect(row(deleted)).toBeNull());
    await page.settle(() => {});
    expect(session.trail()).toEqual(trail);
  });
}

describe("Back in Combos", () => {
  const COMBOS = "/dashboard/combos";
  const opened = (name) => `${COMBOS}?combo=${name}`;
  beforeEach(async () => {
    page.routes["GET /api/combos"] = {
      combos: ["first", "second"].map((id) => ({ id, name: id, models: [] })),
    };
    session.visit(HOME, COMBOS);
    await renderWorkbench(CombosWorkbench);
    await rowShows("first");
  });

  it("has the list behind an item picked by click, then by key", async () => {
    await page.press(row("first"));
    await trailBecomes(HOME, COMBOS, opened("first"));
    await pressKey("j");
    await trailBecomes(HOME, COMBOS, opened("second"));
  });

  it.each([
    ["Esc", () => pressKey("Escape")],
    ["the back button", () => page.click("Back to All combos")],
    ["a press on the open row", () => page.press(row("first"))],
  ])("has no closed item behind the list after %s", async (_name, close) => {
    await page.press(row("first"));
    await trailBecomes(HOME, COMBOS, opened("first"));
    await close();
    await trailBecomes(HOME, COMBOS);
    expect(row("first").getAttribute("aria-current")).toBeNull();
  });

  it("has the list behind a new combo, and adds no step for a new name", async () => {
    page.routes["POST /api/combos"] = { id: "third", name: "third", models: [] };
    await page.click("New");
    await page.type(document.querySelector("[role=dialog] input"), "third");
    await page.click("Create");
    await trailBecomes(HOME, COMBOS, opened("third"));
    await page.click("More");
    await page.press(document.querySelector("[role=menuitem]"));
    await page.type(document.querySelector("[role=dialog] input"), "renamed");
    await page.click("Rename", document.querySelector("[role=dialog]"));
    await trailBecomes(HOME, COMBOS, opened("renamed"));
  });

  it("has no deleted combo behind the list", async () => {
    await page.press(row("second"));
    await deleteFromMenu();
    await trailBecomes(HOME, COMBOS);
    expect(row("second")).toBeNull();
  });

  itClosesOnlyTheDeletedItem({
    list: COMBOS,
    overview: `${COMBOS}?view=overview`,
    deleted: "second",
    sendDelete: deleteFromMenu,
    other: "first",
    otherAddress: opened("first"),
  });
});

describe("Back in Providers", () => {
  const PROVIDERS = "/dashboard/providers";
  const opened = (id) => `${PROVIDERS}?p=${id}`;
  const endpoint = { id: "openai-compatible-demo", name: "Demo", type: "openai-compatible" };
  beforeEach(async () => {
    page.routes["GET /api/providers"] = {
      connections: [
        { id: "a1", provider: "codex", authType: "oauth", name: "Demo", isActive: true },
        { id: "a2", provider: endpoint.id, authType: "apikey", name: "Demo", isActive: true },
      ],
    };
    page.routes["GET /api/provider-nodes"] = {
      nodes: [{ ...endpoint, prefix: "demo", baseUrl: "http://upstream.test/v1" }],
    };
    session.visit(HOME, PROVIDERS);
    await renderWorkbench(ProvidersWorkbench);
    await rowShows("codex");
  });

  it("has the list behind an item opened from a panel", async () => {
    await page.press(panel("Codex"));
    await trailBecomes(HOME, PROVIDERS, opened("codex"));
  });

  it("has the list behind an item opened from the phone's overview", async () => {
    await pressOverviewRow();
    await trailBecomes(HOME, PROVIDERS, `${PROVIDERS}?view=overview`);
    await page.press(panel("Codex"));
    await trailBecomes(HOME, PROVIDERS, opened("codex"));
  });

  it("has no deleted endpoint behind the list, and the focus is in the list", async () => {
    await page.press(row(endpoint.id));
    await trailBecomes(HOME, PROVIDERS, opened(endpoint.id));
    const deleteButton = await page.settle(() => {
      const found = page.findButton("Delete");
      expect(found).toBeTruthy();
      return found;
    });
    deleteButton.focus();
    await page.press(deleteButton);
    await page.click("Confirm", page.dialog("Delete Compatible Node"));
    await trailBecomes(HOME, PROVIDERS);
    expect(row(endpoint.id)).toBeNull();
    await focusLandsOn("codex");
  });

  itClosesOnlyTheDeletedItem({
    list: PROVIDERS,
    overview: `${PROVIDERS}?view=overview`,
    deleted: endpoint.id,
    sendDelete: async () => {
      await page.click("Delete");
      await page.click("Confirm", page.dialog("Delete Compatible Node"));
    },
    other: "codex",
    otherAddress: opened("codex"),
  });
});

describe("Back in Media Providers", () => {
  const MEDIA = "/dashboard/media-providers";
  const EMBEDDINGS = `${MEDIA}?kind=embedding`;
  const SEARCH = `${MEDIA}?kind=webSearch`;
  const switchToSpeech = () =>
    page.press(document.querySelector("[aria-label='Media kind'] [title='Text To Speech']"));
  const afterSwitchingKind = ["the kind was switched", switchToSpeech, [HOME, `${MEDIA}?kind=tts`]];
  beforeEach(async () => {
    page.routes["GET /api/providers"] = {
      connections: [
        { id: "a1", provider: "openai", authType: "apikey", name: "Demo", isActive: true },
      ],
    };
    page.routes["GET /api/provider-nodes"] = {
      nodes: [{ id: "custom-demo", name: "Demo", type: "custom-embedding", prefix: "demo" }],
    };
    page.routes["GET /api/combos"] = {
      combos: ["first", "second"].map((id) => ({ id, name: id, models: [], kind: "webSearch" })),
    };
    session.visit(HOME, EMBEDDINGS);
    await renderWorkbench(MediaWorkbench);
    await rowShows("p:openai");
  });

  describe("with a custom embedding provider", () => {
    const deleteProvider = async () => {
      await page.click("Delete");
      await confirmDelete();
    };

    it("has no deleted provider behind the list", async () => {
      await page.press(row("p:custom-demo"));
      await deleteProvider();
      await trailBecomes(HOME, EMBEDDINGS);
      expect(row("p:custom-demo")).toBeNull();
    });

    itClosesOnlyTheDeletedItem({
      list: EMBEDDINGS,
      overview: `${EMBEDDINGS}&view=overview`,
      deleted: "p:custom-demo",
      sendDelete: deleteProvider,
      other: "p:openai",
      otherAddress: `${EMBEDDINGS}&provider=openai`,
      alsoAfter: [afterSwitchingKind],
    });
  });

  describe("with web search combos", () => {
    const deleteCombo = async () => {
      await page.click("Delete combo");
      await confirmDelete();
    };
    beforeEach(async () => {
      await act(async () => session.visit(HOME, SEARCH));
      await rowShows("c:second");
    });

    it("has no deleted combo behind the list", async () => {
      await page.press(row("c:second"));
      await deleteCombo();
      await trailBecomes(HOME, SEARCH);
      expect(row("c:second")).toBeNull();
    });

    itClosesOnlyTheDeletedItem({
      list: SEARCH,
      overview: `${SEARCH}&view=overview`,
      deleted: "c:second",
      sendDelete: deleteCombo,
      other: "c:first",
      otherAddress: `${SEARCH}&combo=first`,
      alsoAfter: [afterSwitchingKind],
    });
  });

  it("has the list behind an item, also from a panel", async () => {
    await page.press(row("p:openai"));
    const opened = `${MEDIA}?kind=embedding&provider=openai`;
    await trailBecomes(HOME, `${MEDIA}?kind=embedding`, opened);
    await pressKey("Escape");
    await trailBecomes(HOME, `${MEDIA}?kind=embedding`);
    await page.press(panel("OpenAI"));
    await trailBecomes(HOME, `${MEDIA}?kind=embedding`, opened);
  });

  it("closes the item when the kind above the list changes", async () => {
    await page.press(row("p:openai"));
    await switchToSpeech();
    await trailBecomes(HOME, `${MEDIA}?kind=tts`);
  });
});

describe("Back in Quota", () => {
  const QUOTA = "/dashboard/quota";
  const account = (id, provider) => ({
    id,
    provider,
    label: id,
    authType: "oauth",
    isActive: true,
    windows: [],
    hidden: [],
    loading: false,
    unread: false,
    worst: 50,
    status: "ok",
    sortStatus: "ok",
    nextReset: null,
  });
  const openQuota = async (...trail) => {
    session.visit(...trail);
    await renderWorkbench(QuotaWorkbench, {
      accounts: [account("ada", "claude"), account("solo", "groq")],
      actions: { autoPingFor: () => ({}) },
      onRefreshAll: async () => {},
      listFailed: false,
      listing: false,
      onRetryList: () => {},
    });
  };

  it("goes from an account to its provider, then to the list, with only the list behind", async () => {
    await openQuota(HOME, QUOTA);
    await page.press(row("a:solo"));
    await page.press(row("a:ada"));
    await trailBecomes(HOME, QUOTA, `${QUOTA}?account=ada`);
    await page.click("Back to Claude Code");
    await trailBecomes(HOME, QUOTA, `${QUOTA}?provider=claude`);
    await page.click("Back to All accounts");
    await trailBecomes(HOME, QUOTA);
  });

  it("keeps the time range chosen while an account was open", async () => {
    await openQuota(HOME, QUOTA);
    await page.press(row("a:ada"));
    await page.click("7d");
    await trailBecomes(HOME, QUOTA, `${QUOTA}?account=ada&range=7d`);
    await pressKey("Escape");
    await trailBecomes(HOME, `${QUOTA}?range=7d`);
  });

  it("shows the list after closing the overview, or a provider opened from it", async () => {
    await openQuota(HOME, QUOTA);
    await pressOverviewRow();
    await trailBecomes(HOME, QUOTA, `${QUOTA}?view=overview`);
    await page.click("Back to All accounts");
    await trailBecomes(HOME, QUOTA);
    await pressOverviewRow();
    await page.press(row("p:claude"));
    await page.click("Back to All accounts");
    await trailBecomes(HOME, QUOTA);
  });

  it("shows the list in place of an account opened by a link", async () => {
    await openQuota(HOME, `${QUOTA}?account=ada`);
    await pressKey("Escape");
    await trailBecomes(HOME, QUOTA);
  });
});

describe("Back in Proxy Pools", () => {
  const POOLS = "/dashboard/proxy-pools";
  const opened = (id) => `${POOLS}?pool=${id}`;
  beforeEach(async () => {
    page.routes["GET /api/proxy-pools"] = {
      proxyPools: ["first", "second"].map((id) => ({
        id,
        name: id,
        proxyUrl: "http://proxy.test:8080",
        type: "http",
        isActive: true,
      })),
    };
    session.visit(HOME, POOLS);
    await renderWorkbench(ProxyPoolsWorkbench);
    await rowShows("first");
  });

  it("has the list behind a pool, also one opened from the phone's overview", async () => {
    await pressOverviewRow();
    await trailBecomes(HOME, POOLS, `${POOLS}?view=overview`);
    await page.press(row("first"));
    await page.press(row("second"));
    await trailBecomes(HOME, POOLS, opened("second"));
    await page.click("Back to All proxies");
    await trailBecomes(HOME, POOLS);
  });

  it("has no deleted pool behind the list", async () => {
    await page.press(row("first"));
    await trailBecomes(HOME, POOLS, opened("first"));
    await deleteFromMenu();
    await trailBecomes(HOME, POOLS);
    expect(row("first")).toBeNull();
  });

  itClosesOnlyTheDeletedItem({
    list: POOLS,
    overview: `${POOLS}?view=overview`,
    deleted: "first",
    sendDelete: deleteFromMenu,
    other: "second",
    otherAddress: opened("second"),
  });
});

describe("Back in Request Pipelines", () => {
  const PIPELINES = "/dashboard/request-pipelines";
  const opened = (name) => `${PIPELINES}?pipeline=${name}`;
  beforeEach(async () => {
    page.routes["GET /api/settings"] = { requestPipelines: [{ name: "first", rules: [] }] };
    session.visit(HOME, PIPELINES);
    await renderWorkbench(PipelinesWorkbench);
    await rowShows("first");
  });

  it("has the list behind a new pipeline, no step for its new name, and none once deleted", async () => {
    await page.click("New");
    await trailBecomes(HOME, PIPELINES, opened("pipeline"));
    const name = document.querySelector("[data-detail-pane] input");
    name.focus();
    await page.type(name, "renamed");
    await act(async () => name.blur());
    await trailBecomes(HOME, PIPELINES, opened("renamed"));
    await deleteFromMenu();
    await trailBecomes(HOME, PIPELINES);
    expect(row("renamed")).toBeNull();
  });

  it("has no discarded new pipeline behind the list, and keeps a saved one open", async () => {
    await page.click("New");
    await trailBecomes(HOME, PIPELINES, opened("pipeline"));
    await page.press(row("first"));
    await trailBecomes(HOME, PIPELINES, opened("first"));
    await page.click("Discard");
    await page.settle(() => expect(row("pipeline")).toBeNull());
    expect(session.trail()).toEqual([HOME, PIPELINES, opened("first")]);
    await page.click("New");
    await trailBecomes(HOME, PIPELINES, opened("pipeline"));
    await page.click("Discard");
    await trailBecomes(HOME, PIPELINES);
  });

  it("closes the phone's overview to the list", async () => {
    await pressOverviewRow();
    await trailBecomes(HOME, PIPELINES, `${PIPELINES}?view=overview`);
    await page.click("Back to All pipelines");
    await trailBecomes(HOME, PIPELINES);
  });
});

describe("Back in CLI Tools", () => {
  it("has the list behind a tool, and no closed tool behind the list", async () => {
    const TOOLS = "/dashboard/cli-tools";
    session.visit(HOME, TOOLS);
    await renderWorkbench(CliToolsWorkbench);
    await rowShows("codex");
    await page.press(row("codex"));
    await trailBecomes(HOME, TOOLS, `${TOOLS}?tool=codex`);
    await page.press(row("codex"));
    await trailBecomes(HOME, TOOLS);
  });
});
