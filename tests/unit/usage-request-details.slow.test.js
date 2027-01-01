// @module-tag kind/slow
// @module-tag feature/ui
// @vitest-environment happy-dom
import { act, createElement as h, Fragment } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { Dialog } from "@/ui/Dialog";
import { pressTab } from "./helpers/browserTab.js";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { LiveTraffic } = await import("@/app/(dashboard)/dashboard/usage/live/LiveTraffic");
const { FrameSlotsProvider } = await import("@/ui/frame/slots");

const TIMESTAMP = "2026-01-01T10:00:00.000Z";
const request = (id, fields) => ({
  id,
  model: `model-${id}`,
  provider: "openai",
  status: "ok",
  timestamp: TIMESTAMP,
  ...fields,
});
const LOGGED = {
  details: [request("a"), request("b", { status: "error" }), request("c")],
  pagination: { hasNext: false },
};
const UNLOGGED = [
  request("first", { traceId: "first" }),
  request("untraced"),
  request("last", { traceId: "last" }),
];

let root;
let width;
let recent;

function routes(url) {
  const { pathname } = new URL(url, "http://localhost");
  if (pathname === "/api/usage/stats")
    return { recentRequests: recent, activeRequests: [], last10Minutes: [] };
  if (pathname === "/api/usage/breakdown") return { totals: {}, chart: [], models: [], keys: [] };
  if (pathname === "/api/usage/request-details")
    return recent.length ? { details: [], pagination: { hasNext: false } } : LOGGED;
  if (pathname.startsWith("/api/usage/request-details/"))
    return { request: { model: "asked" }, response: { text: "answered" } };
  return { attempts: [], outcome: { status: "ok" } };
}

function fakeMedia() {
  const listeners = new Set();
  const matches = (query) => {
    const least = /min-width: ([\d.]+)rem/.exec(query);
    return least !== null && width >= Number(least[1]) * 16;
  };
  vi.stubGlobal("matchMedia", (query) => ({
    get matches() {
      return matches(query);
    },
    addEventListener: (_, listener) => listeners.add(listener),
    removeEventListener: (_, listener) => listeners.delete(listener),
  }));
  return (next) =>
    act(async () => {
      width = next;
      listeners.forEach((listener) => listener());
    });
}

const panel = () => document.querySelector("[role=dialog]:not([data-closing] *)");
const row = (index) => document.querySelectorAll("button[data-req]")[index];
const shownModel = () => /model-[a-z]+/.exec(panel().textContent)[0];
const button = (label) =>
  [...document.querySelectorAll("button")].find(
    (el) => el.getAttribute("aria-label") === label || el.textContent === label,
  );
const settle = () => act(async () => vi.advanceTimersByTimeAsync(0));
async function click(el) {
  await act(async () => {
    el.focus();
    el.click();
  });
  await settle();
}
async function press(key) {
  const event = new KeyboardEvent("keydown", { key, bubbles: true, cancelable: true });
  await act(async () => document.activeElement.dispatchEvent(event));
  return event;
}

let resizeTo;

async function show({ at = 1440, unlogged = [], beside = null } = {}) {
  width = at;
  recent = unlogged;
  await act(async () =>
    root.render(h(FrameSlotsProvider, null, h(Fragment, null, h(LiveTraffic), beside))),
  );
  await settle();
}

beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url) => ({ ok: true, json: async () => routes(url) })),
  );
  vi.stubGlobal(
    "EventSource",
    class {
      close() {}
    },
  );
  resizeTo = fakeMedia();
  document.body.style.visibility = "visible";
  const host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  document.body.innerHTML = "";
  document.body.removeAttribute("style");
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe("request details on Usage", () => {
  it("steps by key and button in the same open surface, leaving focus where it is", async () => {
    await show();
    await click(row(0));
    const opened = panel();
    expect(document.activeElement).toBe(opened);
    for (const [key, model] of [
      ["j", "model-b"],
      ["ArrowDown", "model-c"],
      ["j", "model-c"],
      ["k", "model-b"],
      ["ArrowUp", "model-a"],
    ]) {
      await press(key);
      expect(shownModel()).toBe(model);
    }
    expect(document.activeElement).toBe(opened);
    await click(button("Next"));
    expect(shownModel()).toBe("model-b");
    expect(document.activeElement).toBe(button("Next"));
    await click(button("Previous"));
    expect(shownModel()).toBe("model-a");
    expect(panel()).toBe(opened);
  });

  it("starts a stepped-to request at the top of its content", async () => {
    await show();
    await click(row(0));
    const content = panel().querySelector("[data-dialog-body]");
    content.scrollTop = 150;
    await press("j");
    expect(shownModel()).toBe("model-b");
    expect(content.scrollTop).toBe(0);
  });

  it("keeps focus in the panel when a step replaces the focused content", async () => {
    await show();
    await click(row(0));
    const copy = panel().querySelector("[data-dialog-body] button");
    copy.focus();
    await press("j");
    expect(copy.isConnected).toBe(false);
    expect(document.activeElement).toBe(panel().querySelector("[data-dialog-body]"));
  });

  it("moves focus to the surface when another request is picked on the page", async () => {
    await show();
    await click(row(0));
    const opened = panel();
    await click(row(2));
    expect(shownModel()).toBe("model-c");
    expect(document.activeElement).toBe(opened);
  });

  it.each(["Escape", "Close"])("%s returns focus to the request shown last", async (way) => {
    await show();
    await click(row(0));
    await press("j");
    await (way === "Escape" ? press("Escape") : click(button("Close")));
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(row(1));
  });

  it("returns focus to the first request when the one shown last can't take it", async () => {
    await show({ unlogged: UNLOGGED });
    await click(row(2));
    await press("k");
    expect(shownModel()).toBe("model-untraced");
    await press("Escape");
    expect(document.activeElement).toBe(row(0));
  });

  it("from md lets Tab leave, keeps focus that is on the page, and steps around its controls", async () => {
    await show();
    await click(row(0));
    expect(panel().hasAttribute("aria-modal")).toBe(false);
    button("Close").focus();
    expect((await press("Tab")).defaultPrevented).toBe(false);
    const all = button("All");
    all.focus();
    await press("j");
    expect(shownModel()).toBe("model-a");
    await press("Escape");
    expect(panel()).toBeNull();
    expect(document.activeElement).toBe(all);
  });

  it("below md is modal and takes focus back when the window narrows to it", async () => {
    await show();
    await click(row(0));
    const opened = panel();
    row(1).focus();
    await resizeTo(375);
    expect(panel()).toBe(opened);
    expect(opened.getAttribute("aria-modal")).toBe("true");
    expect(document.activeElement).toBe(opened);
    [...opened.querySelectorAll("button, pre")].at(-1).focus();
    await pressTab();
    expect(document.activeElement).toBe(button("Close"));
  });

  it("gives Escape and the step keys to a dialog opened over it", async () => {
    const onClose = vi.fn();
    const over = (open) => h(Dialog, { open, onClose, title: "Over it" });
    await show({ beside: over(false) });
    await click(row(0));
    await show({ beside: over(true) });
    await press("j");
    await press("Escape");
    expect(onClose).toHaveBeenCalledTimes(1);
    await show({ beside: over(false) });
    expect(shownModel()).toBe("model-a");
    await press("j");
    expect(shownModel()).toBe("model-b");
  });

  it("closes for good when the errors filter hides its request", async () => {
    await show();
    await click(row(0));
    await click(button("Errors"));
    expect(panel()).toBeNull();
    await click(button("All"));
    expect(panel()).toBeNull();
  });
});
