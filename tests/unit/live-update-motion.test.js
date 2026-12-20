// @vitest-environment happy-dom
import { createElement as h, act } from "react";
import { createRoot } from "react-dom/client";
import fs from "node:fs";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { prefersReducedMotion, readMotionMs, readSpringEasing } = await import("@/ui/live/motion");
const { ListRow } = await import("@/ui/ListRow");
const { StatusDot, StatusLabel } = await import("@/ui/StatusDot");
const { STATUS } = await import("@/ui/status");
const { Skeleton } = await import("@/ui/Skeleton");
const { LiveNumber } = await import("@/ui/live/LiveNumber");
const { CopyButton } = await import("@/ui/CopyButton");
const { FrameSlotsProvider, useFrameSlots } = await import("@/ui/frame/slots");
const { LiveTraffic } = await import("@/app/(dashboard)/dashboard/usage/live/LiveTraffic");

globalThis.IS_REACT_ACT_ENVIRONMENT = true;
const ROOT = path.resolve(import.meta.dirname, "../..");
const GLOBALS_CSS = fs.readFileSync(path.join(ROOT, "src/app/globals.css"), "utf8");

let container;
let root;
let styleEl;
let origMatchMedia;
let origClipboard;
let origFetch;
let origEventSource;
let origRootStyle;
let origReducedMotion;

const restoreProp = (obj, key, desc) => {
  if (desc) Object.defineProperty(obj, key, desc);
  else delete obj[key];
};

const setReducedMotion = (reduced) => {
  if (window.happyDOM?.settings?.device) {
    window.happyDOM.settings.device.prefersReducedMotion = reduced ? "reduce" : "no-preference";
  }
  Object.defineProperty(window, "matchMedia", {
    configurable: true,
    writable: true,
    value: (q) => ({
      matches: reduced && q === "(prefers-reduced-motion: reduce)",
      media: q,
      addEventListener() {},
      removeEventListener() {},
    }),
  });
};

const setSyntheticTokens = () => {
  const s = document.documentElement.style;
  s.setProperty("--motion-effects-fast-duration", "90ms");
  s.setProperty("--motion-effects-fast-easing", "linear(0, 0.9, 1)");
  s.setProperty("--motion-effects-default-duration", "210ms");
  s.setProperty("--motion-effects-default-easing", "linear(0, 0.85, 0.96, 1)");
  s.setProperty("--motion-skeleton-delay", "240ms");
  s.setProperty("--motion-copy-feedback", "0.75s");
  s.setProperty("--accent", "#a44964");
  s.setProperty("--accent-soft", "#f3e7e6");
  s.setProperty("--accent-container", "#f5d9e1");
  s.setProperty("--surface-3", "#eae3d9");
};

const render = async (el) => act(async () => root.render(el));

beforeEach(() => {
  vi.useFakeTimers();
  origMatchMedia = Object.getOwnPropertyDescriptor(window, "matchMedia");
  origClipboard = Object.getOwnPropertyDescriptor(navigator, "clipboard");
  origFetch = Object.getOwnPropertyDescriptor(globalThis, "fetch");
  origEventSource = Object.getOwnPropertyDescriptor(globalThis, "EventSource");
  origRootStyle = document.documentElement.getAttribute("style");
  origReducedMotion = window.happyDOM?.settings?.device?.prefersReducedMotion;
  setReducedMotion(false);
  setSyntheticTokens();
  styleEl = document.createElement("style");
  styleEl.textContent = GLOBALS_CSS;
  document.head.appendChild(styleEl);
  container = document.createElement("div");
  document.body.appendChild(container);
  root = createRoot(container);
});

afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  styleEl.remove();
  for (const ghost of document.body.querySelectorAll("[data-skeleton-exit]")) ghost.remove();
  if (origRootStyle === null) document.documentElement.removeAttribute("style");
  else document.documentElement.setAttribute("style", origRootStyle);
  restoreProp(window, "matchMedia", origMatchMedia);
  restoreProp(navigator, "clipboard", origClipboard);
  restoreProp(globalThis, "fetch", origFetch);
  restoreProp(globalThis, "EventSource", origEventSource);
  if (window.happyDOM?.settings?.device && origReducedMotion !== undefined) {
    window.happyDOM.settings.device.prefersReducedMotion = origReducedMotion;
  }
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("motion token helpers", () => {
  it("parses synthetic ms and s durations and returns 0 when unset", () => {
    expect(readMotionMs("--motion-effects-fast-duration")).toBe(90);
    expect(readMotionMs("--motion-copy-feedback")).toBe(750);
    expect(readMotionMs("--motion-unset-token")).toBe(0);
  });

  it("samples non-linear spring easing distinctly from linear and falls back to linear", () => {
    const ease = readSpringEasing("--motion-effects-default-easing");
    expect(ease(-0.5)).toBe(0);
    expect(ease(0)).toBe(0);
    expect(ease(0.5)).toBeCloseTo(0.905, 3);
    expect(ease(1.5)).toBe(1);

    const fallback = readSpringEasing("--motion-missing-easing");
    expect(fallback(0.5)).toBe(0.5);
  });

  it("detects prefers-reduced-motion", () => {
    expect(prefersReducedMotion()).toBe(false);
    setReducedMotion(true);
    expect(prefersReducedMotion()).toBe(true);
  });
});

describe("ListRow live-update highlight", () => {
  it("highlights on version change and remounts the highlight layer on consecutive updates", async () => {
    await render(h(ListRow, { title: "OpenAI", version: "ok:1" }));
    const btn = container.querySelector("button");
    expect(btn.querySelector("[data-live-highlight]")).toBeNull();

    await render(h(ListRow, { title: "OpenAI", version: "ok:2" }));
    const first = btn.querySelector("[data-live-highlight]");
    expect(first).not.toBeNull();
    const firstStyle = getComputedStyle(first);
    expect(firstStyle.animationName).toBe("live-highlight-in, live-highlight-out");
    expect(firstStyle.animationDuration).toBe("90ms, 210ms");
    expect(firstStyle.animationDelay).toBe("0s, 90ms");
    expect(firstStyle.backgroundColor).toBe("#f3e7e6");
    expect(["", "none"]).toContain(firstStyle.boxShadow);

    await render(h(ListRow, { title: "OpenAI", version: "ok:3" }));
    const second = btn.querySelector("[data-live-highlight]");
    expect(second).not.toBeNull();
    expect(second).not.toBe(first);
  });

  it("highlights a selected row without hiding selection", async () => {
    await render(h(ListRow, { title: "OpenAI", version: "ok:1", active: true }));
    const btn = container.querySelector("button");
    expect(btn.getAttribute("aria-current")).toBe("true");
    expect(btn.querySelector("[data-live-highlight]")).toBeNull();

    await render(h(ListRow, { title: "OpenAI", version: "ok:2", active: true }));
    const layer = btn.querySelector("[data-live-highlight]");
    expect(btn.getAttribute("aria-current")).toBe("true");
    expect(layer).not.toBeNull();
    const layerStyle = getComputedStyle(layer);
    expect(layerStyle.zIndex).toBe("-1");
    expect(layerStyle.backgroundColor).toBe("#eae3d9");
    expect(["", "none"]).toContain(layerStyle.boxShadow);
  });

  it("skips the highlight under prefers-reduced-motion", async () => {
    setReducedMotion(true);
    await render(h(ListRow, { title: "OpenAI", version: "ok:1" }));
    await render(h(ListRow, { title: "OpenAI", version: "ok:2" }));
    expect(container.querySelector("[data-live-highlight]")).toBeNull();
  });
});

describe("StatusDot steady in-flight mark and fade", () => {
  it.each([false, true])(
    "keeps the halo mounted across live changes and computes opacity and transition duration (reducedMotion=%s)",
    async (reduced) => {
      setReducedMotion(reduced);
      await render(h(StatusDot, { status: "pending", live: false }));
      const halo = container.querySelector("[data-halo]");
      expect(halo).not.toBeNull();
      expect(getComputedStyle(halo).opacity).toBe("0");
      expect(getComputedStyle(halo).transitionDuration).toBe(reduced ? "0s" : "90ms");

      await render(h(StatusDot, { status: "pending", live: true }));
      expect(container.querySelector("[data-halo]")).toBe(halo);
      expect(getComputedStyle(halo).opacity).toBe("1");
      expect(["", "none"]).toContain(getComputedStyle(halo).animationName);
    },
  );

  it("renders pending status steadily with StatusLabel", async () => {
    expect(STATUS.pending.dot).not.toContain("animate-pulse");
    await render(h(StatusLabel, { status: "pending" }));
    const label = container.firstElementChild;
    expect(label.textContent).toContain("Checking");
    expect(getComputedStyle(label).transitionDuration).toBe("90ms");
    expect(["", "none"]).toContain(getComputedStyle(label).animationName);
  });
});

describe("Skeleton delay, fade-in, and fade-out", () => {
  it.each([false, true])(
    "computes skeleton animation timing and visibility (reducedMotion=%s)",
    (reduced) => {
      setReducedMotion(reduced);
      const el = document.createElement("span");
      el.className = "skeleton";
      container.append(el);

      const enterStyle = getComputedStyle(el);
      expect(enterStyle.opacity).toBe("0");
      expect(enterStyle.animationDelay).toBe("240ms");
      expect(enterStyle.animationDuration).toBe(reduced ? "0s" : "90ms");
      if (!reduced) {
        const exit = document.createElement("span");
        exit.className = "skeleton-out";
        container.append(exit);
        const exitStyle = getComputedStyle(exit);
        expect(exitStyle.animationName).toBe("skeleton-out");
        expect(exitStyle.animationDuration).toBe("90ms");
      }
    },
  );

  it("skips fade-out ghost when loading ends before --motion-skeleton-delay", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    await render(h(Skeleton, { className: "h-4 w-24" }));
    now = 150;
    await render(null);
    expect(document.body.querySelector("[data-skeleton-exit]")).toBeNull();
  });

  it("fades out without layout shift when unmounted after --motion-skeleton-delay", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    await render(h(Skeleton, { className: "h-4 w-24" }));
    now = 300;
    await render(null);

    const ghost = document.body.querySelector("[data-skeleton-exit]");
    expect(ghost).not.toBeNull();
    expect(ghost.style.position).toBe("fixed");
    expect(ghost.style.pointerEvents).toBe("none");
    expect(ghost.classList.contains("skeleton-out")).toBe(true);

    await act(async () => {
      vi.advanceTimersByTime(91);
    });
    expect(document.body.querySelector("[data-skeleton-exit]")).toBeNull();
  });

  it("fades out from partial opacity when unmounted during fade-in and from 1 after fade-in", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    await render(h(Skeleton, { className: "h-4 w-24" }));
    now = 270;
    await render(null);

    const midGhost = document.body.querySelector("[data-skeleton-exit]");
    expect(midGhost).not.toBeNull();
    const midFrom = Number(midGhost.style.getPropertyValue("--skeleton-exit-from"));
    expect(midFrom).toBeGreaterThan(0);
    expect(midFrom).toBeLessThan(1);
    midGhost.remove();

    await render(h(Skeleton, { className: "h-4 w-24" }));
    now = 670;
    await render(null);

    const fullGhost = document.body.querySelector("[data-skeleton-exit]");
    expect(fullGhost).not.toBeNull();
    expect(fullGhost.style.getPropertyValue("--skeleton-exit-from")).toBe("1");
  });

  it("skips fade-out ghost under prefers-reduced-motion", async () => {
    setReducedMotion(true);
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    await render(h(Skeleton, { className: "h-4 w-24" }));
    now = 300;
    await render(null);
    expect(document.body.querySelector("[data-skeleton-exit]")).toBeNull();
  });

  it("keeps fade-out ghost through unrelated scroll and skips it across route navigation", async () => {
    let now = 0;
    vi.spyOn(performance, "now").mockImplementation(() => now);
    await render(h(Skeleton, { className: "h-4 w-24" }));
    now = 300;
    await render(null);
    expect(document.body.querySelector("[data-skeleton-exit]")).not.toBeNull();
    const other = document.createElement("div");
    container.append(other);
    other.dispatchEvent(new Event("scroll", { bubbles: false }));
    expect(document.body.querySelector("[data-skeleton-exit]")).not.toBeNull();
    await act(async () => {
      vi.advanceTimersByTime(91);
    });
    expect(document.body.querySelector("[data-skeleton-exit]")).toBeNull();

    const prevPath = location.pathname;
    await render(h(Skeleton, { className: "h-4 w-24" }));
    now = 600;
    history.pushState(null, "", "/other-route");
    await render(null);
    expect(document.body.querySelector("[data-skeleton-exit]")).toBeNull();
    history.replaceState(null, "", prevPath);
  });
});

describe("LiveNumber spring count", () => {
  it("follows the non-linear spring curve without overshoot and announces only the final value", async () => {
    let now = 0;
    const frames = [];
    vi.spyOn(performance, "now").mockImplementation(() => now);
    vi.spyOn(globalThis, "requestAnimationFrame").mockImplementation((cb) => {
      frames.push(cb);
      return frames.length;
    });
    vi.spyOn(globalThis, "cancelAnimationFrame").mockImplementation(() => {});

    await render(h(LiveNumber, { value: 100 }));
    await render(h(LiveNumber, { value: 200 }));

    const visual = container.querySelector('[aria-hidden="true"]');
    const polite = container.querySelector('[aria-live="polite"]');
    expect(polite.textContent).toBe("200");

    now = 105;
    await act(async () => frames.shift()(now));
    const mid = Number(visual.textContent.replaceAll(",", ""));
    expect(mid).toBeGreaterThan(180);
    expect(mid).toBeLessThan(200);

    now = 220;
    await act(async () => frames.shift()(now));
    expect(visual.textContent).toBe("200");
    expect(polite.textContent).toBe("200");
  });

  it("jumps immediately under prefers-reduced-motion", async () => {
    setReducedMotion(true);
    await render(h(LiveNumber, { value: 10 }));
    await render(h(LiveNumber, { value: 42 }));
    expect(container.querySelector('[aria-hidden="true"]').textContent).toBe("42");
    expect(container.querySelector('[aria-live="polite"]').textContent).toBe("42");
  });
});

describe("CopyButton feedback timer", () => {
  it("holds the check icon for the synthetic --motion-copy-feedback duration", async () => {
    Object.defineProperty(navigator, "clipboard", {
      configurable: true,
      value: { writeText: vi.fn().mockResolvedValue(undefined) },
    });
    await render(h(CopyButton, { value: "secret" }));
    const btn = container.querySelector("button");
    expect(btn.textContent).toContain("content_copy");

    await act(async () => btn.click());
    expect(btn.textContent).toContain("check");

    await act(async () => {
      vi.advanceTimersByTime(749);
    });
    expect(btn.textContent).toContain("check");

    await act(async () => {
      vi.advanceTimersByTime(2);
    });
    expect(btn.textContent).toContain("content_copy");
  });
});

describe("LiveTraffic feed highlights and InFlight steady mark", () => {
  const setupLiveTraffic = (initialPayload, olderPage = []) => {
    let payload = initialPayload;
    const sources = [];
    globalThis.fetch = vi.fn(async (url) => {
      const u = String(url);
      const body = u.includes("/api/usage/stats")
        ? payload.stats
        : u.includes("/api/usage/breakdown")
          ? payload.breakdown
          : u.includes("page=2")
            ? { details: olderPage, pagination: { hasNext: false } }
            : payload.details;
      return { ok: true, json: async () => body };
    });
    globalThis.EventSource = class {
      constructor() {
        sources.push(this);
      }
      close() {}
    };
    return {
      async hydrate() {
        await act(async () => {
          await vi.advanceTimersByTimeAsync(1);
        });
      },
      async push(nextPayload) {
        payload = nextPayload;
        await act(async () => {
          for (const es of sources) {
            es.onmessage?.({ data: JSON.stringify(payload.stats) });
          }
          await vi.advanceTimersByTimeAsync(1001);
        });
      },
    };
  };

  const makeDetail = (id, outTokens) => ({
    id,
    timestamp: "2026-12-20T04:00:00Z",
    model: "gpt-4.1",
    provider: "openai",
    status: "ok",
    tokens: { prompt_tokens: 100, completion_tokens: outTokens },
    cost: 0.01,
    latency: { total: 500 },
  });

  const makePayload = (details, activeRequests = [], hasNext = false) => ({
    stats: { activeRequests, last10Minutes: [{ requests: details.length }] },
    breakdown: { totals: { requests: details.length }, chart: [], models: [], keys: [] },
    details: { details, pagination: { hasNext } },
  });

  it("does not highlight older rows appended via Load older", async () => {
    const feed = setupLiveTraffic(makePayload([makeDetail("req-2", 50)], [], true), [
      makeDetail("req-1", 40),
      makeDetail("req-0", 30),
    ]);
    await render(h(FrameSlotsProvider, null, h(LiveTraffic)));
    await feed.hydrate();

    const loadOlderBtn = Array.from(container.querySelectorAll("button")).find((b) =>
      b.textContent?.includes("Load older requests"),
    );
    expect(loadOlderBtn).not.toBeNull();
    await act(async () => {
      loadOlderBtn.click();
    });

    const older1 = container.querySelector('[data-req="req-1"]');
    const older0 = container.querySelector('[data-req="req-0"]');
    expect(older1).not.toBeNull();
    expect(older0).not.toBeNull();
    expect(older1.querySelector("[data-live-highlight]")).toBeNull();
    expect(older0.querySelector("[data-live-highlight]")).toBeNull();
  });

  it("highlights new arrivals and updated selected rows without flashing on hydration", async () => {
    const feed = setupLiveTraffic(makePayload([makeDetail("req-1", 50)]));
    await render(h(FrameSlotsProvider, null, h(LiveTraffic)));
    await feed.hydrate();

    const row1 = container.querySelector('[data-req="req-1"]');
    expect(row1).not.toBeNull();
    expect(row1.querySelector("[data-live-highlight]")).toBeNull();

    await feed.push(makePayload([makeDetail("req-2", 80), makeDetail("req-1", 50)]));
    expect(container.querySelector('[data-req="req-2"] [data-live-highlight]')).not.toBeNull();
    expect(container.querySelector('[data-req="req-1"] [data-live-highlight]')).toBeNull();

    await act(async () => {
      container.querySelector('[data-req="req-1"]').click();
    });
    expect(container.querySelector('[data-req="req-1"]').getAttribute("aria-current")).toBe("true");

    await feed.push(makePayload([makeDetail("req-2", 80), makeDetail("req-1", 120)]));
    const selected = container.querySelector('[data-req="req-1"]');
    expect(selected.getAttribute("aria-current")).toBe("true");
    expect(selected.querySelector("[data-live-highlight]")).not.toBeNull();
  });

  it("treats the first non-empty load as seen without flashing, then highlights subsequent arrivals", async () => {
    const feed = setupLiveTraffic(makePayload([]));
    await render(h(FrameSlotsProvider, null, h(LiveTraffic)));
    await feed.hydrate();

    await feed.push(makePayload([makeDetail("req-2", 60), makeDetail("req-1", 50)]));
    expect(container.querySelector('[data-req="req-2"] [data-live-highlight]')).toBeNull();
    expect(container.querySelector('[data-req="req-1"] [data-live-highlight]')).toBeNull();

    await feed.push(
      makePayload([makeDetail("req-3", 70), makeDetail("req-2", 60), makeDetail("req-1", 50)]),
    );
    expect(container.querySelector('[data-req="req-3"] [data-live-highlight]')).not.toBeNull();
    expect(container.querySelector('[data-req="req-2"] [data-live-highlight]')).toBeNull();
    expect(container.querySelector('[data-req="req-1"] [data-live-highlight]')).toBeNull();
  });

  it("skips FeedRow highlights for arrivals and updates under prefers-reduced-motion", async () => {
    setReducedMotion(true);
    const feed = setupLiveTraffic(makePayload([makeDetail("req-1", 50)]));
    await render(h(FrameSlotsProvider, null, h(LiveTraffic)));
    await feed.hydrate();

    await feed.push(makePayload([makeDetail("req-2", 80), makeDetail("req-1", 120)]));
    expect(container.querySelector('[data-req="req-2"] [data-live-highlight]')).toBeNull();
    expect(container.querySelector('[data-req="req-1"] [data-live-highlight]')).toBeNull();
  });

  it("deduplicates overlapping older pages without looping or flashing", async () => {
    const page2 = [makeDetail("req-2", 50), makeDetail("req-1", 40)];
    const page3 = [makeDetail("req-1", 40), makeDetail("req-0", 30)];
    let payload = makePayload([makeDetail("req-3", 60)], [], true);
    globalThis.fetch = vi.fn(async (url) => {
      const u = String(url);
      const body = u.includes("/api/usage/stats")
        ? payload.stats
        : u.includes("/api/usage/breakdown")
          ? payload.breakdown
          : u.includes("page=2")
            ? { details: page2, pagination: { hasNext: true } }
            : u.includes("page=3")
              ? { details: page3, pagination: { hasNext: false } }
              : payload.details;
      return { ok: true, json: async () => body };
    });
    globalThis.EventSource = class {
      close() {}
    };

    await render(h(FrameSlotsProvider, null, h(LiveTraffic)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });

    const loadOlder = () =>
      Array.from(container.querySelectorAll("button")).find((b) =>
        b.textContent?.includes("Load older requests"),
      );
    await act(async () => {
      loadOlder().click();
    });
    await act(async () => {
      loadOlder().click();
    });

    expect(container.querySelectorAll('[data-req="req-1"]').length).toBe(1);
    expect(container.querySelectorAll("[data-live-highlight]").length).toBe(0);
  });

  it("flashes only the newly prepended row in the stats-only feed", async () => {
    const recent1 = {
      timestamp: "2026-12-20T04:00:00Z",
      model: "gpt-4.1",
      provider: "openai",
      status: "ok",
      promptTokens: 100,
      completionTokens: 50,
    };
    const recent2 = {
      timestamp: "2026-12-20T04:01:00Z",
      model: "gpt-4.1",
      provider: "openai",
      status: "ok",
      promptTokens: 120,
      completionTokens: 60,
    };
    const makeStatsOnly = (recentRequests) => ({
      stats: { activeRequests: [], last10Minutes: [], recentRequests },
      breakdown: { totals: { requests: recentRequests.length }, chart: [], models: [], keys: [] },
      details: { details: [], pagination: { hasNext: false } },
    });

    const feed = setupLiveTraffic(makeStatsOnly([recent1]));
    await render(h(FrameSlotsProvider, null, h(LiveTraffic)));
    await feed.hydrate();
    expect(container.querySelectorAll("[data-live-highlight]").length).toBe(0);

    await feed.push(makeStatsOnly([recent2, recent1]));
    const rows = Array.from(container.querySelectorAll("[data-req]"));
    expect(rows.length).toBe(2);
    expect(rows[0].querySelector("[data-live-highlight]")).not.toBeNull();
    expect(rows[1].querySelector("[data-live-highlight]")).toBeNull();
  });

  it("does not flash rows when switching period while the next fetch is in flight", async () => {
    const resolvers = [];
    const todayPayload = makePayload([makeDetail("req-today", 50)]);
    const weekPayload = makePayload([makeDetail("req-week", 90)]);
    globalThis.fetch = vi.fn(async (url) => {
      const u = String(url);
      if (u.includes("period=7d")) {
        await new Promise((r) => {
          resolvers.push(r);
        });
        const body = u.includes("/api/usage/stats") ? weekPayload.stats : weekPayload.breakdown;
        return { ok: true, json: async () => body };
      }
      if (resolvers.length > 0 && u.includes("/api/usage/request-details")) {
        return { ok: true, json: async () => weekPayload.details };
      }
      const body = u.includes("/api/usage/stats")
        ? todayPayload.stats
        : u.includes("/api/usage/breakdown")
          ? todayPayload.breakdown
          : todayPayload.details;
      return { ok: true, json: async () => body };
    });
    globalThis.EventSource = class {
      close() {}
    };

    await render(h(FrameSlotsProvider, null, h(LiveTraffic)));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(container.querySelector('[data-req="req-today"]')).not.toBeNull();

    const btn7d = Array.from(container.querySelectorAll("button")).find(
      (b) => b.textContent?.trim() === "7d",
    );
    await act(async () => {
      btn7d.click();
      await vi.advanceTimersByTimeAsync(1);
    });
    expect(resolvers.length).toBeGreaterThan(0);
    await act(async () => {
      for (const r of resolvers) r();
      await Promise.resolve();
    });

    const weekRow = container.querySelector('[data-req="req-week"]');
    expect(weekRow).not.toBeNull();
    expect(weekRow.querySelector("[data-live-highlight]")).toBeNull();
  });

  it.each([false, true])(
    "renders a populated InFlight panel with a steady pending mark (reducedMotion=%s)",
    async (reduced) => {
      setReducedMotion(reduced);
      const feed = setupLiveTraffic(
        makePayload([], [{ model: "claude-sonnet", provider: "anthropic", count: 1 }]),
      );
      await render(h(FrameSlotsProvider, null, h(LiveTraffic)));
      await feed.hydrate();

      expect(container.textContent).toContain("claude-sonnet");
      expect(container.querySelector(".animate-spin")).toBeNull();
      expect(container.innerHTML).not.toContain("animate-spin");
      const inFlightPanel = Array.from(container.querySelectorAll("div")).find((d) =>
        d.textContent?.includes("In flight"),
      );
      const halos = Array.from(inFlightPanel.querySelectorAll("[data-halo='on']"));
      expect(halos.length).toBeGreaterThanOrEqual(2);
      for (const halo of halos) {
        expect(getComputedStyle(halo).opacity).toBe("1");
        expect(["", "none"]).toContain(getComputedStyle(halo).animationName);
      }
    },
  );

  it("sets TopBar in-flight words in accent-text when requests are in flight and muted when idle", async () => {
    const SlotHost = () => {
      const { setCenter } = useFrameSlots();
      return h("div", { ref: setCenter });
    };
    const feed = setupLiveTraffic(
      makePayload([], [{ model: "claude-sonnet", provider: "anthropic", count: 2 }]),
    );
    await render(h(FrameSlotsProvider, null, h(SlotHost), h(LiveTraffic)));
    await feed.hydrate();

    const findInFlight = () =>
      Array.from(container.querySelectorAll("span")).find((el) =>
        /^\d+\s+in flight$/.test(el.textContent?.trim() ?? ""),
      );

    const activeMark = findInFlight();
    expect(activeMark).not.toBeNull();
    expect(activeMark.textContent?.trim()).toBe("2 in flight");
    expect(activeMark.className).toContain("text-accent-text");
    expect(activeMark.querySelector("b").className).not.toContain("text-text");

    await feed.push(makePayload([], []));
    const idleMark = findInFlight();
    expect(idleMark).not.toBeNull();
    expect(idleMark.textContent?.trim()).toBe("0 in flight");
    expect(idleMark.className).not.toContain("text-accent-text");
    expect(idleMark.querySelector("b").className).toContain("text-text");
  });
});
