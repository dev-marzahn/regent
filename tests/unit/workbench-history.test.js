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
const { MediaWorkbench } =
  await import("@/app/(dashboard)/dashboard/media-providers/workbench/MediaWorkbench");
const { ProvidersWorkbench } =
  await import("@/app/(dashboard)/dashboard/providers/workbench/ProvidersWorkbench");
const { FrameSlotsProvider } = await import("@/ui/frame/slots");
const { useWorkbenchHistory } = await import("@/ui/useWorkbenchHistory");
const { clickedPage } = await import("./helpers/clickedPage.js");

const page = clickedPage();
const HOME = "/dashboard/usage";
const LIST = "/dashboard/things";
const trailBecomes = (...trail) => page.settle(() => expect(session.trail()).toEqual(trail));

describe("the address of a workbench", () => {
  const DETAIL_PARAMS = ["item", "view"];
  let goTo;
  function Things({ onReady }) {
    const goToAddress = useWorkbenchHistory(DETAIL_PARAMS);
    useEffect(() => onReady(goToAddress), [onReady, goToAddress]);
    return null;
  }
  const keepGoTo = (goToAddress) => {
    goTo = goToAddress;
  };
  const from = async (...trail) => {
    session.visit(...trail);
    await page.render(h(Things, { onReady: keepGoTo }));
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
});

const renderWorkbench = (component) =>
  page.render(
    h(RouterContext.Provider, { value: session.router }, h(FrameSlotsProvider, null, h(component))),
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
const focusLandsOn = (id) => page.settle(() => expect(document.activeElement).toBe(row(id)));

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
    await page.click("More");
    await page.press(
      [...document.querySelectorAll("[role=menuitem]")].find((el) =>
        el.textContent.includes("Delete"),
      ),
    );
    await page.click("Delete", document.querySelector("[role=alertdialog]"));
    await trailBecomes(HOME, COMBOS);
    expect(row("second")).toBeNull();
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
    await page.press(document.querySelector("section button:not([data-id]).mb-3"));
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
});

describe("Back in Media Providers", () => {
  const MEDIA = "/dashboard/media-providers";
  beforeEach(async () => {
    page.routes["GET /api/providers"] = {
      connections: [
        { id: "a1", provider: "openai", authType: "apikey", name: "Demo", isActive: true },
      ],
    };
    session.visit(HOME, `${MEDIA}?kind=embedding`);
    await renderWorkbench(MediaWorkbench);
    await rowShows("p:openai");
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
    await page.press(document.querySelector("[aria-label='Media kind'] [title='Text To Speech']"));
    await trailBecomes(HOME, `${MEDIA}?kind=tts`);
  });
});
