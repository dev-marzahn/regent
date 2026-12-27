// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { PathnameContext } from "next/dist/shared/lib/hooks-client-context.shared-runtime";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ReferenceThatSurvivesGarbageCollection } from "./helpers/heldReference.js";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));

const { AppFrame } = await import("@/ui/frame/AppFrame");
const { ListRow } = await import("@/ui/ListRow");
const { ListSkeleton } = await import("@/ui/Skeleton");
const { WorkbenchDetail, WorkbenchList } = await import("@/ui/Workbench");

let host;
let root;
let pageMotions;
let reducedMotion;

beforeEach(() => {
  pageMotions = [];
  reducedMotion = false;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("WeakRef", ReferenceThatSurvivesGarbageCollection);
  vi.stubGlobal(
    "fetch",
    vi.fn(async () => Response.json({})),
  );
  vi.stubGlobal("matchMedia", (query) => ({
    matches: query.includes("reduced-motion") && reducedMotion,
    addEventListener() {},
    removeEventListener() {},
  }));
  Element.prototype.animate = function (frames) {
    const scroller = host.querySelector("main");
    const isDetail = this !== scroller && this.matches("main");
    if (isDetail || this.contains(scroller.parentElement))
      pageMotions.push({ translate: frames.translate, showing: this.textContent });
    return { finished: new Promise(() => {}) };
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete Element.prototype.animate;
  vi.unstubAllGlobals();
});

const show = (pathname, content = null) =>
  act(async () =>
    root.render(h(PathnameContext.Provider, { value: pathname }, h(AppFrame, null, content))),
  );
const text = (words) => h("p", null, words);
const enteringFrom = () => {
  const travel = pageMotions.find(({ translate }) => translate);
  if (!travel) return pageMotions.length ? "in place" : "nowhere";
  return travel.translate[0].includes("-1") ? "above" : "below";
};

describe("a page change", () => {
  it.each([
    ["a later destination", "/dashboard/providers", "/dashboard/skills", "below"],
    ["an earlier destination", "/dashboard/skills", "/dashboard/providers", "above"],
    ["Settings, the last one", "/dashboard/skills", "/dashboard/profile", "below"],
    ["a page the rail doesn't have", "/dashboard/skills", "/dashboard/mitm", "in place"],
    ["a page within the destination", "/dashboard/providers", "/dashboard/providers/x", "nowhere"],
  ])("brings in %s from its side", async (_name, from, to, side) => {
    await show(from, text("Old"));
    expect(enteringFrom()).toBe("nowhere");
    await show(to, text("New"));
    expect(enteringFrom()).toBe(side);
  });

  it.each([
    ["a workbench", "/dashboard/providers"],
    ["a page in the padded column", "/dashboard/usage"],
  ])("starts with the first content of %s, once", async (_name, to) => {
    await show("/dashboard/skills", text("Old"));
    await show(to);
    expect(pageMotions).toEqual([]);
    await show(to, text("New"));
    await vi.waitFor(() => expect(enteringFrom()).toBe("above"));
    expect(new Set(pageMotions.map(({ showing }) => showing))).toEqual(new Set(["New"]));
    const played = pageMotions.length;
    await show(to, h("div", null, text("New"), text("More")));
    expect(pageMotions).toHaveLength(played);
  });

  it("moves a workbench whole, not its detail again when the list loads", async () => {
    const workbench = (selected) =>
      h(
        "div",
        null,
        h(
          WorkbenchList,
          { selected, loading: !selected, header: null },
          selected ? h(ListRow, { id: selected, title: "Alpha" }) : h(ListSkeleton),
        ),
        h(WorkbenchDetail, { detailOpen: !!selected, backLabel: "All", onBack() {} }, selected),
      );
    await show("/dashboard/skills", text("Old"));
    await show("/dashboard/providers", workbench(null));
    const played = pageMotions.length;
    expect(enteringFrom()).toBe("above");
    await show("/dashboard/providers", workbench("alpha"));
    expect(pageMotions).toHaveLength(played);
    await show("/dashboard/providers", workbench("beta"));
    expect(pageMotions.length).toBeGreaterThan(played);
  });

  it("forgets a page left before it had content", async () => {
    await show("/dashboard/combos", text("Old"));
    await show("/dashboard/providers");
    await show("/dashboard/skills", text("New"));
    await vi.waitFor(() => expect(enteringFrom()).toBe("below"));
    expect(pageMotions.filter(({ translate }) => translate)).toHaveLength(1);
  });

  it("switches at once under reduced motion", async () => {
    reducedMotion = true;
    await show("/dashboard/providers", text("Old"));
    await show("/dashboard/skills", text("New"));
    expect(pageMotions).toEqual([]);
  });
});
