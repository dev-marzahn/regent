import { afterEach, beforeEach, describe, expect, it } from "vite-plus/test";
import { runPageChecks } from "../../scripts/ui-smoke/page-checks.mjs";
import { mountHappyDom } from "./helpers/happyDom.js";

const VIEWPORT_HEIGHT = 812;

describe("ui-smoke document height check", () => {
  let dom;

  beforeEach(() => {
    dom = mountHappyDom();
  });

  afterEach(() => dom.cleanup());

  function layOutDocument(documentHeight) {
    Object.defineProperties(document.documentElement, {
      clientHeight: { value: VIEWPORT_HEIGHT },
      scrollHeight: { value: documentHeight },
    });
  }

  function layOutElement(id, { offsetParent, bottom }) {
    const element = document.getElementById(id);
    Object.defineProperty(element, "offsetParent", { value: offsetParent });
    element.getBoundingClientRect = () => new dom.win.DOMRect(0, bottom - 1, 1, 1);
  }

  function findingsFor(mainOverflow, documentHeight) {
    dom.container.innerHTML = `<main style="overflow-y: ${mainOverflow}">Combo</main>`;
    layOutDocument(documentHeight);
    return runPageChecks().map(({ check, detail }) => ({ check, detail }));
  }

  it.each(["hidden", "auto"])(
    "reports a document taller than an app frame whose main is overflow %s",
    (mainOverflow) => {
      expect(findingsFor(mainOverflow, VIEWPORT_HEIGHT + 400)).toEqual([
        { check: "overflow", detail: "document scrolls past the app frame" },
      ]);
    },
  );

  it("names the element positioned against the page, not the one main clips", () => {
    dom.container.innerHTML = `
      <main style="overflow-y: hidden">
        <span id="stretches-page" style="position: absolute">Ready</span>
        <div id="row" style="position: relative">
          <span id="stays-in-row" style="position: absolute">Ready</span>
        </div>
      </main>`;
    layOutDocument(1212);
    layOutElement("stretches-page", { offsetParent: document.body, bottom: 1212 });
    layOutElement("stays-in-row", {
      offsetParent: document.getElementById("row"),
      bottom: 1130,
    });

    expect(runPageChecks().map(({ extra }) => extra)).toEqual([
      "scrollHeight 1212 > 812; span#stretches-page bottom=1212",
    ]);
  });

  it("passes a document that ends with the app frame", () => {
    expect(findingsFor("hidden", VIEWPORT_HEIGHT)).toEqual([]);
  });

  it("passes a tall page that has no app frame and scrolls as a document", () => {
    expect(findingsFor("visible", VIEWPORT_HEIGHT + 400)).toEqual([]);
  });
});
