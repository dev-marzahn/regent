// @vitest-environment happy-dom
import { act, createElement as h, useLayoutEffect } from "react";
import { createRoot } from "react-dom/client";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));

const { AppFrame } = await import("@/ui/frame/AppFrame");
const { BuildInfoProvider } = await import("@/ui/BuildTag");
const { SettingsPage } =
  await import("@/app/(dashboard)/dashboard/profile/settings/SettingsPage.tsx");

const SECTION_MARGIN = 24;
let host;
let root;
let layout;
let growthObservers;
let browserHistory;

const main = () => host.querySelector("main");

beforeEach(() => {
  layout = { sectionTop: 600, end: 1000 };
  growthObservers = new Set();
  browserHistory = Object.assign(new EventTarget(), { currentEntry: { key: "opened" } });
  vi.stubGlobal("navigation", browserHistory);
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", () => new Promise(() => {}));
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(notify) {
        this.notify = notify;
      }
      observe() {
        growthObservers.add(this);
      }
      unobserve() {}
      disconnect() {
        growthObservers.delete(this);
      }
    },
  );
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(() => {
    main().scrollTop = Math.min(layout.sectionTop - SECTION_MARGIN, layout.end);
  });
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  window.location.hash = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const show = (pathname, page) => {
  const value = { version: null, buildKind: "development" };
  const frame = h(BuildInfoProvider, { value }, h(AppFrame, null, page));
  return act(async () => root.render(h(PathnameContext.Provider, { value: pathname }, frame)));
};

const showUsage = () => show("/dashboard/usage", h("p", null, "Usage"));

function Arrival({ scroll }) {
  useLayoutEffect(scroll, [scroll]);
  return h(SettingsPage);
}

const showRouting = (scroll) => {
  window.location.hash = "#routing";
  return show("/dashboard/profile", h(Arrival, { scroll }));
};

const moveInHistory = (navigationType, key) => {
  browserHistory.currentEntry = { key };
  browserHistory.dispatchEvent(Object.assign(new Event("currententrychange"), { navigationType }));
};

const followLinkToRouting = async () => {
  await showUsage();
  moveInHistory("push", "linked");
  await showRouting(() => document.getElementById("routing").scrollIntoView());
};

const goBackToRouting = async ({ from }) => {
  await showUsage();
  moveInHistory("traverse", "visited");
  moveInHistory("replace", "visited");
  await showRouting(() => {
    main().scrollTop = Math.min(from, layout.end);
  });
};

const settingsGrowsTo = (grown) => {
  layout = grown;
  for (const observer of growthObservers) observer.notify([]);
};

const scrollTo = (top) => {
  main().scrollTop = top;
  main().dispatchEvent(new Event("scroll"));
};

describe("a link from another page to a section of Settings", () => {
  it("keeps the section in place while the page grows", async () => {
    await followLinkToRouting();
    settingsGrowsTo({ sectionTop: 900, end: 2000 });
    main().dispatchEvent(new Event("scroll"));
    settingsGrowsTo({ sectionTop: 1300, end: 4000 });
    expect(main().scrollTop).toBe(1300 - SECTION_MARGIN);
  });

  it("follows the end of the page for a section too near it", async () => {
    layout = { sectionTop: 1400, end: 1000 };
    await followLinkToRouting();
    settingsGrowsTo({ sectionTop: 2400, end: 2000 });
    expect(main().scrollTop).toBe(2000);
  });

  it.each([
    ["scrolls", () => scrollTo(200), 200],
    ["turns the wheel", () => window.dispatchEvent(new Event("wheel")), 576],
    ["taps", () => window.dispatchEvent(new Event("pointerdown")), 576],
    ["presses a key", () => window.dispatchEvent(new Event("keydown")), 576],
  ])("leaves a reader who %s where they are", async (_name, actOnPage, place) => {
    await followLinkToRouting();
    actOnPage();
    settingsGrowsTo({ sectionTop: 1300, end: 4000 });
    expect(main().scrollTop).toBe(place);
    expect(main().style.overflowAnchor).toBe("");
  });

  it.each([
    ["the top", 0, 0],
    ["the end of the loading page", 3500, 1000],
  ])("leaves a reader whom Back brings to %s there", async (_name, from, place) => {
    layout = { sectionTop: 1400, end: 1000 };
    await goBackToRouting({ from });
    settingsGrowsTo({ sectionTop: 2400, end: 2000 });
    expect(main().scrollTop).toBe(place);
  });

  it("keeps the section in place for a link followed after Back", async () => {
    await goBackToRouting({ from: 0 });
    await followLinkToRouting();
    settingsGrowsTo({ sectionTop: 1300, end: 4000 });
    expect(main().scrollTop).toBe(1300 - SECTION_MARGIN);
  });

  it("hands scrolling back when the reader leaves before Settings has loaded", async () => {
    await followLinkToRouting();
    const scroller = main();
    expect(scroller.style.overflowAnchor).toBe("none");
    await showUsage();
    expect(scroller.style.overflowAnchor).toBe("");
  });
});
