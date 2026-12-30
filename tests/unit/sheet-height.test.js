// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Dialog } from "@/ui/Dialog";

const onClose = vi.fn();
let host;
let root;
let layout;
let moves;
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
const reportContentSize = () => act(() => sizeReports.forEach((report) => report()));

class FakeMotion {
  playState = "running";
  currentTime = 0;
  effect = { getComputedTiming: () => ({ endTime: 1 }) };
  constructor(height) {
    this.height = height;
  }
  cancel() {
    this.playState = "idle";
  }
  commitStyles() {}
}

const isUnderWay = (motion) => motion?.playState === "running" && motion.currentTime < 1;

beforeEach(() => {
  vi.clearAllMocks();
  layout = { sheet: true, reducedMotion: false, content: 300, moving: null, opening: null };
  moves = [];
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("ResizeObserver", FakeResizeObserver);
  vi.stubGlobal("CSSTransition", class extends FakeMotion {});
  vi.stubGlobal("matchMedia", (query) => ({
    matches: query.includes("reduced-motion") ? layout.reducedMotion : !layout.sheet,
  }));
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockImplementation(() => {
    if (isUnderWay(moves.at(-1))) return layout.moving;
    return isUnderWay(layout.opening?.motion) ? layout.opening.height : layout.content;
  });
  Element.prototype.getAnimations = () =>
    [...moves, layout.opening?.motion].filter((motion) => motion?.playState === "running");
  Element.prototype.animate = function ({ height }) {
    moves.push(new FakeMotion(height));
    return moves.at(-1);
  };
  host = document.body.appendChild(document.createElement("div"));
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.replaceChildren();
  delete Element.prototype.animate;
  delete Element.prototype.getAnimations;
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const open = (props) =>
  act(async () =>
    root.render(h(Dialog, { open: true, onClose, title: "Edit", ...props }, h("input"))),
  );
const contentBecomes = (height) => {
  layout.content = height;
  reportContentSize();
};
const heights = () => moves.map(({ height }) => height);
const enter = (type, height) => {
  const field = document.querySelector("input");
  field.type = type;
  layout.content = height;
  field.dispatchEvent(new Event("input", { bubbles: true }));
  reportContentSize();
};

describe("a bottom sheet whose content changes height", () => {
  it("moves to the new height, and from where it is on a second change", async () => {
    await open();
    contentBecomes(500);
    layout.moving = 420;
    contentBecomes(350);
    expect(heights()).toEqual([
      ["300px", "500px"],
      ["420px", "350px"],
    ]);
    expect(moves[0].playState).toBe("idle");
  });

  it("moves once for content that takes several frames to open", async () => {
    await open();
    layout.moving = 300;
    layout.content = 340;
    layout.opening = { motion: new FakeMotion() };
    for (const height of [302, 315, 333]) {
      layout.opening.height = height;
      reportContentSize();
    }
    layout.opening = null;
    reportContentSize();
    expect(heights()).toEqual([["300px", "340px"]]);
  });

  it.each([
    ["under reduced motion", { reducedMotion: true }],
    ["as a centred dialog", { sheet: false }],
  ])("is at the new height at once %s", async (_, setting) => {
    Object.assign(layout, setting);
    await open();
    contentBecomes(500);
    expect(moves).toEqual([]);
  });

  it.each(["text", "time", "number"])(
    "is at the height typing in a %s field gives it at once, and moves for what comes later",
    async (type) => {
      await open();
      enter(type, 500);
      expect(moves).toEqual([]);
      contentBecomes(300);
      expect(heights()).toEqual([["500px", "300px"]]);
    },
  );

  it("moves for a ticked checkbox", async () => {
    await open();
    enter("checkbox", 500);
    expect(heights()).toEqual([["300px", "500px"]]);
  });

  it("follows a resized window at once, and moves from there", async () => {
    await open();
    layout.content = 250;
    window.dispatchEvent(new Event("resize"));
    reportContentSize();
    expect(moves).toEqual([]);
    contentBecomes(280);
    expect(heights()).toEqual([["250px", "280px"]]);
  });
});

describe("a dialog's title row", () => {
  const names = () => [...document.querySelectorAll("[role=dialog] button")].map(nameOf);
  const nameOf = (button) => button.getAttribute("aria-label") ?? button.textContent;

  it("takes the caller's controls before Close", async () => {
    await open({ headerControls: h("button", null, "Next") });
    expect(names()).toEqual(["Next", "Close"]);
  });

  it("can leave Close out, and Escape and the scrim still close it", async () => {
    await open({ showClose: false });
    expect(names()).toEqual([]);
    document.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    document.querySelector(".dialog-scrim").click();
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
