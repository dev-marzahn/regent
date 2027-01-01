// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import { act, createElement as h } from "react";
import { flushSync } from "react-dom";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { useNotificationStore } from "@/store/notificationStore";
import { useListKeyboard } from "@/ui/useListKeyboard";

const nav = vi.hoisted(() => ({ show: () => {}, search: "" }));
vi.mock("next/navigation", async () => {
  const { useState } = await import("react");
  const replace = (url) => nav.show(new URL(url, "http://localhost").search);
  return {
    useRouter: () => ({ push: replace, replace }),
    useSearchParams: () => {
      const [search, setSearch] = useState(nav.search);
      nav.show = (next) => {
        nav.search = next;
        setSearch(next);
      };
      return new URLSearchParams(search);
    },
  };
});
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { CombosWorkbench } =
  await import("@/app/(dashboard)/dashboard/combos/workbench/CombosWorkbench");

const [A, B, C] = ["openai/demo-a", "openai/demo-b", "openai/demo-c"];
const ROW_HEIGHT = 60;

let root;
let combos;
let saves;

function answer(url, init) {
  if (init?.method === "PUT") {
    const { models } = JSON.parse(init.body);
    saves.push(models);
    combos = combos.map((c) => (url.endsWith(`/${c.id}`) ? { ...c, models } : c));
    return {};
  }
  return { "/api/combos": { combos }, "/api/combos/readiness": { steps: {} } }[url] ?? {};
}

function rowsAreStacked() {
  const { innerHeight, innerWidth } = window;
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(function () {
    if (this.matches("ol")) return new DOMRect(0, 0, 300, this.children.length * ROW_HEIGHT);
    if (this.matches("ol > li")) {
      const place = [...this.parentElement.children].indexOf(this);
      return new DOMRect(0, place * ROW_HEIGHT, 300, ROW_HEIGHT);
    }
    return new DOMRect(0, 0, innerWidth, innerHeight);
  });
}

const settle = () => act(async () => new Promise((resolve) => setTimeout(resolve, 0)));
const handles = () => [...document.querySelectorAll('[aria-label="Drag to reorder"]')];
const openCombo = () => new URLSearchParams(nav.search).get("combo");
const order = () =>
  [...document.querySelectorAll("ol > li .font-mono")].map((step) => step.textContent);

const renderBetweenListenersAsBrowsersDo = () => flushSync(() => {});
async function press(...keys) {
  for (const key of keys) {
    document.addEventListener("keydown", renderBetweenListenersAsBrowsersDo, { once: true });
    const code = { " ": "Space", "/": "Slash", j: "KeyJ", k: "KeyK" }[key] ?? key;
    const event = new KeyboardEvent("keydown", { key, code, bubbles: true, cancelable: true });
    await act(async () => document.activeElement.dispatchEvent(event));
    await settle();
  }
}

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.stubGlobal("fetch", async (url, init) => Response.json(answer(url, init)));
  rowsAreStacked();
  nav.search = "?combo=second";
  saves = [];
  combos = ["first", "second", "third"].map((name) => ({ id: name, name, models: [A, B, C] }));
  root = createRoot(document.body.appendChild(document.createElement("div")));
  await act(async () => root.render(h(CombosWorkbench)));
  await settle();
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe("a combo step lifted with Space", () => {
  it.each([
    ["down from the first place", 0, ["ArrowDown"], [B, A, C]],
    ["up from the last place", 2, ["ArrowUp"], [A, C, B]],
    ["on past the last place", 1, ["ArrowDown", "ArrowDown"], [A, C, B]],
    ["on past the first place", 1, ["ArrowUp", "ArrowUp"], [B, A, C]],
  ])("moves %s and is saved where Space drops it", async (_way, place, arrows, moved) => {
    handles()[place].focus();
    await press(" ", ...arrows);
    expect(openCombo()).toBe("second");
    expect(saves).toEqual([]);
    await press(" ");
    expect(saves).toEqual([moved]);
    expect(order()).toEqual(moved);
    expect(openCombo()).toBe("second");
  });

  it("goes back on Escape, and only the next Escape closes the combo", async () => {
    handles()[0].focus();
    await press(" ", "ArrowDown", "Escape");
    expect(openCombo()).toBe("second");
    expect(order()).toEqual([A, B, C]);
    expect(saves).toEqual([]);
    await press("Escape");
    expect(openCombo()).toBeNull();
  });

  it("keeps j, k and / from the list", async () => {
    handles()[0].focus();
    for (const key of ["j", "k", "/"]) {
      await press(" ", key);
      expect(openCombo(), key).toBe("second");
      expect(document.activeElement, key).toBe(handles()[0]);
      await press("Escape");
    }
  });

  it("keeps focus on its handle after the drop, ready for the next move", async () => {
    handles()[0].focus();
    await press(" ", "ArrowDown", " ");
    expect(document.activeElement).toBe(handles()[1]);
    await press(" ", "ArrowDown", " ");
    expect(order()).toEqual([B, C, A]);
  });

  describe("while the save of its last move is still open", () => {
    let answerOpenSave;
    beforeEach(() => {
      const openSaves = [];
      answerOpenSave = async (response) => {
        openSaves.shift()(response);
        await settle();
      };
      vi.stubGlobal("fetch", async (url, init) => {
        const refused =
          init?.method === "PUT" && (await new Promise((resolve) => openSaves.push(resolve)));
        return refused || Response.json(answer(url, init));
      });
    });

    it("moves on from where it was dropped, and both moves are saved in turn", async () => {
      handles()[0].focus();
      await press(" ", "ArrowDown", " ");
      expect(order()).toEqual([B, A, C]);
      await press(" ", "ArrowDown", " ");
      expect(order()).toEqual([B, C, A]);
      await answerOpenSave();
      expect(order()).toEqual([B, C, A]);
      await answerOpenSave();
      expect(saves).toEqual([
        [B, A, C],
        [B, C, A],
      ]);
      expect(order()).toEqual([B, C, A]);
    });

    it("keeps a move that was lifted before the save returned", async () => {
      handles()[0].focus();
      await press(" ", "ArrowDown", " ", " ");
      await answerOpenSave();
      await press("ArrowDown", " ");
      await answerOpenSave();
      expect(saves.at(-1)).toEqual([B, C, A]);
      expect(order()).toEqual([B, C, A]);
    });

    it("goes back to the saved order with a message when the save fails", async () => {
      handles()[0].focus();
      await press(" ", "ArrowDown", " ");
      await answerOpenSave(Response.json({ error: "Couldn't save" }, { status: 500 }));
      expect(order()).toEqual([A, B, C]);
      expect(useNotificationStore.getState().notifications).toEqual([
        expect.objectContaining({ type: "error", message: "Couldn't save" }),
      ]);
    });
  });
});

describe("the list's keys on a step's handle with nothing lifted", () => {
  it.each([
    ["ArrowDown", "third"],
    ["j", "third"],
    ["ArrowUp", "first"],
    ["k", "first"],
    ["Escape", null],
  ])("%s opens %s", async (key, opened) => {
    handles()[0].focus();
    await press(key);
    expect(openCombo()).toBe(opened);
  });

  it("/ focuses the search", async () => {
    handles()[0].focus();
    await press("/");
    expect(document.activeElement.getAttribute("aria-label")).toBe("Combos, models");
  });
});

it("Enter opens the selected row in a list that has a page for it", async () => {
  const onEnter = vi.fn();
  function List() {
    useListKeyboard({ order: ["a", "b"], selected: "b", onSelect: () => {}, onEnter });
    return null;
  }
  await act(async () => root.render(h(List)));
  await press("Enter");
  expect(onEnter).toHaveBeenCalledExactlyOnceWith("b");
});
