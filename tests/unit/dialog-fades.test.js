// @vitest-environment happy-dom
import { act, createElement as h, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Dialog, Field, Textarea } from "@/ui";

const VIEW_HEIGHT = 400;
const SCROLL_PADDING = 28;
const LINE_HEIGHT = 20;
const PLAIN_TOP = 100;
const FIELD_TOP = 900;

let host;
let root;
let heights;
const sizeReports = new Set();

class FakeResizeObserver {
  constructor(report) {
    this.report = report;
  }
  observe() {
    sizeReports.add(this.report);
  }
  disconnect() {
    sizeReports.delete(this.report);
  }
}

const body = () => document.querySelector("[data-dialog-body]");
const reportSizes = () => act(() => sizeReports.forEach((report) => report()));
const isMeasured = (element) => element.matches("[data-dialog-body]");

function scrollIntoFakeView({ block }) {
  const [marginStart = 0, marginEnd = 0] = this.style.scrollMarginBlock
    .split(" ")
    .filter(Boolean)
    .map(Number.parseFloat);
  const top = this.id === "plain" ? PLAIN_TOP : FIELD_TOP;
  const bottom = top + heights.field;
  const atStart = top - marginStart - SCROLL_PADDING;
  const atEnd = bottom + marginEnd + SCROLL_PADDING - VIEW_HEIGHT;
  const nearest = Math.min(
    Math.max(body().scrollTop, Math.min(atStart, atEnd)),
    Math.max(atStart, atEnd),
  );
  body().scrollTop = block === "start" ? atStart : nearest;
}

beforeEach(() => {
  heights = { content: 1000, field: 100 };
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  const layout = (property, height) =>
    vi.spyOn(HTMLElement.prototype, property, "get").mockImplementation(function () {
      return height(this);
    });
  layout("scrollHeight", (element) => (isMeasured(element) ? heights.content : 0));
  layout("clientHeight", (element) => (isMeasured(element) ? VIEW_HEIGHT : heights.field));
  layout("offsetHeight", (element) => (isMeasured(element) ? VIEW_HEIGHT : heights.field));
  layout("offsetTop", (element) => LINE_HEIGHT * (element.previousSibling?.data?.length ?? 0));
  vi.spyOn(HTMLElement.prototype, "scrollIntoView").mockImplementation(scrollIntoFakeView);
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = async (props) => {
  const content = h(
    Fragment,
    null,
    h("button", { id: "plain" }, "Plain"),
    h(
      Field,
      { label: "Notes" },
      h(Textarea, { defaultValue: "0123456789", style: { lineHeight: `${LINE_HEIGHT}px` } }),
    ),
  );
  await act(async () =>
    root.render(
      h(Dialog, { open: true, onClose: vi.fn(), title: "Edit", footer: "Save", ...props }, content),
    ),
  );
  body().style.scrollPaddingBlockStart = `${SCROLL_PADDING}px`;
  body().style.scrollPaddingBlockEnd = `${SCROLL_PADDING}px`;
  document.activeElement.blur();
  body().scrollTop = 0;
  reportSizes();
};
const scrollTo = (top) =>
  act(() => {
    body().scrollTop = top;
    body().dispatchEvent(new Event("scroll"));
  });
const fades = () =>
  [...document.querySelectorAll("[data-dialog-fades] > span")].map(({ dataset }) => ({
    edge: dataset.edge,
    shown: "shown" in dataset,
  }));
const shownEdges = () => fades().flatMap(({ edge, shown }) => (shown ? [edge] : []));

describe("the fades of a dialog's content", () => {
  it("shows one at each edge that hides content", async () => {
    await open();
    expect(shownEdges()).toEqual(["bottom"]);
    scrollTo(300);
    expect(shownEdges()).toEqual(["top", "bottom"]);
    scrollTo(600);
    expect(shownEdges()).toEqual(["top"]);
  });

  it("has none at the bottom without a footer", async () => {
    await open({ footer: undefined });
    scrollTo(300);
    expect(fades()).toEqual([{ edge: "top", shown: true }]);
  });

  it("follows content that grows and shrinks without a scroll", async () => {
    heights.content = VIEW_HEIGHT;
    await open();
    expect(shownEdges()).toEqual([]);
    heights.content = 1000;
    reportSizes();
    expect(shownEdges()).toEqual(["bottom"]);
    heights.content = VIEW_HEIGHT;
    reportSizes();
    expect(shownEdges()).toEqual([]);
  });
});

describe("focus inside a dialog's content", () => {
  const textarea = () => document.querySelector("textarea");
  const plain = () => document.querySelector("#plain");
  const mouse = (type, target) => target.dispatchEvent(new MouseEvent(type, { bubbles: true }));
  const moveCursor = (at, direction) => {
    textarea().setSelectionRange(0, at, direction);
    document.dispatchEvent(new Event("selectionchange"));
  };
  const isClearOfFades = (top, height) =>
    top >= body().scrollTop + SCROLL_PADDING &&
    top + height <= body().scrollTop + VIEW_HEIGHT - SCROLL_PADDING;
  const isLineClearOfFades = (line) => isClearOfFades(FIELD_TOP + line * LINE_HEIGHT, LINE_HEIGHT);

  it("scrolls the whole field clear, or to the start of a control that doesn't fit", async () => {
    await open();
    textarea().focus();
    expect(isClearOfFades(FIELD_TOP, heights.field)).toBe(true);
    heights.field = 380;
    plain().focus();
    expect(isClearOfFades(PLAIN_TOP, LINE_HEIGHT)).toBe(true);
  });

  it("waits for the release of a press", async () => {
    await open();
    mouse("mousedown", textarea());
    textarea().focus();
    moveCursor(3);
    expect(body().scrollTop).toBe(0);
    mouse("mouseup", textarea());
    expect(isClearOfFades(FIELD_TOP, heights.field)).toBe(true);
  });

  it("stays where it is after a press beside the focused control", async () => {
    await open();
    textarea().focus();
    body().scrollTop = 0;
    mouse("mousedown", plain());
    mouse("mouseup", plain());
    expect(body().scrollTop).toBe(0);
  });

  it("follows the cursor's line in a text field that doesn't fit", async () => {
    heights.field = 380;
    await open();
    textarea().focus();
    body().scrollTop = 0;
    moveCursor(5);
    expect(isLineClearOfFades(5)).toBe(true);
    body().scrollTop = 2000;
    moveCursor(5, "backward");
    expect(isLineClearOfFades(0)).toBe(true);
  });

  it("leaves other fields alone when the selection changes", async () => {
    await open();
    plain().focus();
    body().scrollTop = 0;
    document.dispatchEvent(new Event("selectionchange"));
    expect(body().scrollTop).toBe(0);
  });
});
