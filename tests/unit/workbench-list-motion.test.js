// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { ListAddRow, ListGroup, ListRow } from "@/ui/ListRow";
import { ListMessage, NoMatches } from "@/ui/Panel";
import { WorkbenchList } from "@/ui/Workbench";

const ROW_HEIGHT = 50;
const LIST = new DOMRect(0, 0, 300, 400);
const SECOND_LINE = "second line";
const SECOND_LINE_HEIGHT = 20;
const NARROW = "narrow";
const SCROLLBAR_WIDTH = 8;

let host;
let root;
let motions;
let highlightTime;

const partsIn = (list) =>
  [...list.children].flatMap((el) => (el.matches(".ui-list-group") ? [...el.children] : [el]));
const partsOfList = () => partsIn(host.querySelector(".ui-workbench-rows"));
const heightOf = (part) =>
  part.textContent.includes(SECOND_LINE) ? ROW_HEIGHT + SECOND_LINE_HEIGHT : ROW_HEIGHT;
const heightOfAll = (parts) => parts.reduce((sum, part) => sum + heightOf(part), 0);

const headerOf = (height) => h("header", { style: { height: `${height}px` } });
const headerHeight = () => Number.parseFloat(host.querySelector("header")?.style.height ?? 0);
const listHeight = () => LIST.height - headerHeight();
const listWidth = () => (host.querySelector(`.${NARROW}`) ? LIST.width / 2 : LIST.width);
const scrollbarWidth = () => (heightOfAll(partsOfList()) > listHeight() ? SCROLLBAR_WIDTH : 0);

beforeEach(() => {
  motions = [];
  highlightTime = 0;
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  Element.prototype.animate = function (keyframes) {
    const { promise, resolve } = Promise.withResolvers();
    motions.push({ el: this, keyframes, end: resolve });
    return { finished: promise, cancel() {} };
  };
  Element.prototype.getAnimations = () => [
    {
      get currentTime() {
        return highlightTime;
      },
      set currentTime(time) {
        highlightTime = time;
      },
    },
  ];
  vi.spyOn(Element.prototype, "getClientRects").mockReturnValue([LIST]);
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function () {
    const parts = partsOfList();
    const place = parts.indexOf(this);
    if (place < 0) return LIST;
    const top = headerHeight() + heightOfAll(parts.slice(0, place));
    return new DOMRect(8, top, 280, heightOf(this));
  });
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockImplementation(listWidth);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(listHeight);
  vi.spyOn(HTMLElement.prototype, "clientWidth", "get").mockImplementation(
    () => listWidth() - scrollbarWidth(),
  );
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  delete Element.prototype.animate;
  delete Element.prototype.getAnimations;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

async function show(
  groups,
  {
    addRow = false,
    loading = false,
    versions = {},
    renamed = {},
    subtitles = {},
    header = null,
  } = {},
) {
  motions = [];
  const rowOf = (key) => {
    const name = renamed[key] ?? key;
    const subtitle = subtitles[key];
    return h(ListRow, { key, id: name, title: name, version: versions[key], subtitle });
  };
  await act(async () =>
    root.render(
      h(
        WorkbenchList,
        { label: "Providers", selected: null, loading, header },
        Object.entries(groups).map(([title, ids]) =>
          h(ListGroup, { key: title, title }, ids.map(rowOf)),
        ),
        addRow && h(ListAddRow, { onClick() {} }, "Add"),
      ),
    ),
  );
}

const nameOf = (el) => el.querySelector(".text-title-medium")?.textContent ?? el.textContent.trim();
const row = (id) => host.querySelector(`[data-id="${id}"]`);
const leaving = () => [...host.querySelector(".ui-list-leaving").children];
const leavingFrom = () => Object.fromEntries(leaving().map((el) => [nameOf(el), el.style.top]));
const movedBy = () =>
  Object.fromEntries(
    motions
      .filter(({ keyframes }) => keyframes.translate)
      .map(({ el, keyframes }) => [nameOf(el), keyframes.translate[0]]),
  );
const fadedIn = () =>
  motions
    .filter(({ keyframes }) => keyframes.offset === 0 && keyframes.opacity === "0")
    .map(({ el }) => nameOf(el));
const highlightOf = (id) => row(id).querySelector("[data-live-highlight]");

describe("a workbench list that changes", () => {
  it("fades out what a search removes where it stood, moves the rest, and fades it back in", async () => {
    await show({ Live: ["alpha", "beta", "gamma"] }, { addRow: true });
    await show({ Live: ["gamma"] });
    expect(leavingFrom()).toEqual({ alpha: "50px", beta: "100px", addAdd: "200px" });
    expect(movedBy()).toEqual({ gamma: "0 100px" });
    expect(host.querySelector(".ui-list-leaving").inert).toBe(true);
    expect(host.querySelectorAll("[data-id]")).toHaveLength(1);
    motions.forEach(({ end }) => end());
    await vi.waitFor(() => expect(leaving()).toHaveLength(0));

    await show({ Live: ["alpha", "beta", "gamma"] }, { addRow: true });
    expect(fadedIn()).toEqual(["alpha", "beta", "addAdd"]);
    expect(movedBy()).toEqual({ gamma: "0 -100px" });
  });

  it("fades a renamed row out under its old name and in under the new one", async () => {
    await show({ Combos: ["alpha", "beta", "gamma"] });
    await show({ Combos: ["alpha", "beta", "gamma"] }, { renamed: { alpha: "delta" } });
    expect(leavingFrom()).toEqual({ alpha: "50px" });
    expect(fadedIn()).toEqual(["delta"]);
    expect(movedBy()).toEqual({});

    await show({ Combos: ["alpha", "beta"] }, { renamed: { alpha: "epsilon" } });
    expect(leavingFrom()).toEqual({ alpha: "50px", delta: "50px", gamma: "150px" });
    expect(fadedIn()).toEqual(["epsilon"]);
  });

  describe("with the same rows in the same order", () => {
    const rows = { Live: ["alpha", "beta", "gamma"] };
    const taller = { alpha: SECOND_LINE };

    it("moves the parts below a row that grows or shrinks", async () => {
      await show(rows, { addRow: true });
      await show(rows, { addRow: true, subtitles: taller });
      expect(movedBy()).toEqual({ beta: "0 -20px", gamma: "0 -20px", addAdd: "0 -20px" });
      expect(fadedIn()).toEqual([]);
      expect(leaving()).toEqual([]);

      await show(rows, { addRow: true });
      expect(movedBy()).toEqual({ beta: "0 20px", gamma: "0 20px", addAdd: "0 20px" });
    });

    it("moves the parts below a row whose growth brings in the scrollbar", async () => {
      const header = headerOf(LIST.height - 4 * ROW_HEIGHT);
      await show(rows, { header });
      await show(rows, { header, subtitles: taller });
      expect(scrollbarWidth()).toBe(SCROLLBAR_WIDTH);
      expect(movedBy()).toEqual({ beta: "0 -20px", gamma: "0 -20px" });
    });

    it.each([
      ["nothing changes height", {}],
      ["only the header changes", { header: headerOf(30) }],
      [
        "its width changes and rows wrap",
        { header: h("div", { className: NARROW }), subtitles: taller },
      ],
      [
        "a taller header brings in the scrollbar and rows wrap",
        { header: headerOf(LIST.height - 3 * ROW_HEIGHT), subtitles: taller },
      ],
    ])("plays nothing when %s", async (_change, options) => {
      await show(rows);
      await show(rows, options);
      expect(motions).toEqual([]);
    });

    it("plays nothing under reduced motion", async () => {
      vi.stubGlobal("matchMedia", () => ({ matches: true }));
      await show(rows);
      await show(rows, { subtitles: taller });
      expect(motions).toEqual([]);
    });
  });

  it("plays nothing when it has only finished loading", async () => {
    await show({}, { loading: true });
    await show({ Live: ["alpha"] }, { addRow: true });
    expect(motions).toEqual([]);
  });

  it("fades a row whose way is longer than the list, and skips one that is never in view", async () => {
    const ids = Array.from({ length: 12 }, (_, i) => `row-${i}`);
    await show({ Live: ids });
    await show({ Live: [...ids.slice(1), ids[0]] });
    expect(leavingFrom()).toEqual({ "row-0": "50px" });
    expect(fadedIn()).toEqual([]);
    expect(Object.keys(movedBy())).toEqual(ids.slice(1, 8));

    await show({ Live: ids });
    expect(fadedIn()).toEqual(["row-0"]);
  });

  it.each(["no-preference", "reduce"])(
    "keeps focus on a row that changes group (motion: %s)",
    async (motion) => {
      vi.stubGlobal("matchMedia", () => ({ matches: motion === "reduce" }));
      await show({ Failing: ["alpha"], Live: ["beta", "gamma"] });
      row("gamma").focus();
      await show({ Failing: ["alpha", "gamma"], Live: ["beta"] });
      expect(document.activeElement).toBe(row("gamma"));
      expect(leaving()).toEqual([]);
      expect(movedBy().gamma).toBe(motion === "reduce" ? undefined : "0 100px");
    },
  );

  it("changes the words of its empty line at once", async () => {
    const showMessage = async (message) => {
      motions = [];
      await act(async () =>
        root.render(
          h(WorkbenchList, { label: "Combos", selected: null, loading: false, header: null }, [
            message,
          ]),
        ),
      );
    };
    await showMessage(h("div", { key: "searched" }, h(NoMatches, { query: "zz" })));
    await showMessage(h(ListMessage, { key: "cleared" }, "No combos yet."));
    expect(leaving()).toEqual([]);
    expect(fadedIn()).toEqual([]);
    expect(host.querySelector(".ui-workbench-rows").textContent).toBe("No combos yet.");
  });

  it("lights up a row whose version changes with its group, once", async () => {
    await show({ Failing: ["alpha"], Live: ["beta", "gamma"] }, { versions: { gamma: "ok" } });
    await show({ Failing: ["alpha", "gamma"], Live: ["beta"] }, { versions: { gamma: "down" } });
    expect(highlightOf("gamma")).not.toBeNull();
    expect(highlightOf("beta")).toBeNull();
    await show({ Failing: ["alpha"], Live: ["beta"] });
    await show({ Failing: ["alpha", "gamma"], Live: ["beta"] }, { versions: { gamma: "ok" } });
    expect(highlightOf("gamma")).toBeNull();
  });

  it("goes on with a running highlight when the row changes group again", async () => {
    await show({ Failing: ["alpha"], Live: ["beta"] }, { versions: { beta: 1 } });
    await show({ Failing: ["alpha"], Live: ["beta"] }, { versions: { beta: 2 } });
    const { liveHighlight } = highlightOf("beta").dataset;
    highlightTime = 70;
    await show({ Failing: ["alpha", "beta"] }, { versions: { beta: 2 } });
    expect(highlightOf("beta").dataset.liveHighlight).toBe(liveHighlight);
    expect(highlightTime).toBe(70);
  });
});
