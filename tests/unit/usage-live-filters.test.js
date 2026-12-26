// @vitest-environment happy-dom
import { createElement as h } from "react";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("@/shared/components/LanguageSwitcher", () => ({ default: () => null }));
vi.mock("@/shared/components/ProviderIcon", () => ({ default: () => null }));

const { LiveTraffic } = await import("@/app/(dashboard)/dashboard/usage/live/LiveTraffic");
const { FrameSlotsProvider } = await import("@/ui/frame/slots");

const MODELS = Array.from({ length: 9 }, (_, i) => `model-${i}`);
const detail = (id, model) => ({
  id,
  model,
  provider: "openai",
  status: "ok",
  timestamp: new Date().toISOString(),
  tokens: { prompt_tokens: 5, completion_tokens: 3 },
});

const routes = (url) => {
  const u = new URL(url, "http://localhost");
  if (u.pathname === "/api/usage/stats")
    return { recentRequests: [], activeRequests: [], last10Minutes: [] };
  if (u.pathname === "/api/usage/breakdown")
    return {
      totals: { requests: 9 },
      chart: [],
      models: MODELS.map((model) => ({ model, requests: 1, promptTokens: 1 })),
      keys: [{ key: "id:k1", name: "Acme", requests: 9, cost: 1, charge: 2 }],
    };
  const page = Number(u.searchParams.get("page"));
  const model = u.searchParams.get("model") ?? "model-0";
  return { details: [detail(`r${page}-${model}`, model)], pagination: { hasNext: page < 2 } };
};

class FakeEventSource {
  close() {}
}

const TURNS_TO_DRAW = 20;

function createUsagePage() {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  vi.useFakeTimers();
  const fetchMock = vi.fn(async (url) => ({ ok: true, json: async () => routes(url) }));
  vi.stubGlobal("fetch", fetchMock);
  vi.stubGlobal("EventSource", FakeEventSource);
  const container = document.createElement("div");
  document.body.appendChild(container);
  const root = createRoot(container);
  let closed = false;
  let running = Promise.resolve();

  const run = (step) => {
    if (closed) throw new Error("This page's test is over");
    running = Promise.resolve(act(step));
    return running;
  };
  const settle = async (change = () => {}) => {
    await run(async () => change());
    await run(async () => {
      await vi.advanceTimersByTimeAsync(0);
    });
  };
  const drawn = async (name, find) => {
    for (let turn = 0; turn < TURNS_TO_DRAW; turn++) {
      const element = find();
      if (element) return element;
      await settle();
    }
    throw new Error(`The page never drew ${name}`);
  };
  const button = (text) =>
    [...container.querySelectorAll("button")].find(
      (b) => !b.hasAttribute("data-req") && b.textContent.includes(text),
    );

  const requestedUrls = () => fetchMock.mock.calls.map(([url]) => url);

  return {
    container,
    fetchMock,
    button,
    settle,
    requestedUrls,
    lastBreakdownUrl: () =>
      requestedUrls().findLast((url) => url.startsWith("/api/usage/breakdown")),
    async open() {
      await settle(() => root.render(h(FrameSlotsProvider, null, h(LiveTraffic))));
      await drawn("its heading", () => container.querySelector("h1"));
    },
    async click(text) {
      const target = await drawn(`the button "${text}"`, () => button(text));
      await settle(() => target.click());
    },
    leave: () => settle(() => root.render(null)),
    async close() {
      closed = true;
      await Promise.allSettled([running]);
      await act(async () => root.unmount());
      container.remove();
      vi.unstubAllGlobals();
      vi.useRealTimers();
    },
  };
}

async function drawOnceOutsideTheTimeLimits() {
  const page = createUsagePage();
  await page.open();
  await page.close();
}
await drawOnceOutsideTheTimeLimits();

beforeEach((context) => {
  const page = createUsagePage();
  context.page = page;
  return () => page.close();
});

describe("Usage page without a free stream", () => {
  it("shows its numbers and feed, and goes live by itself once a place is free", async ({ page }) => {
    const streams = [];
    class LimitedEventSource {
      static CLOSED = 2;
      readyState = 0;
      constructor() {
        streams.push(this);
      }
      close() {
        this.readyState = LimitedEventSource.CLOSED;
      }
      refuse() {
        this.readyState = LimitedEventSource.CLOSED;
        this.onerror();
      }
    }
    vi.stubGlobal("EventSource", LimitedEventSource);
    const wait = (ms) => page.settle(() => vi.advanceTimersByTimeAsync(ms));

    await page.open();
    await page.settle(() => streams[0].refuse());
    expect(page.container.querySelectorAll("[data-req]")).toHaveLength(1);
    expect(page.container.textContent).toContain("Requests9");
    expect(streams).toHaveLength(1);

    await wait(60_000);
    expect(streams).toHaveLength(2);
    await page.settle(() => streams[1].refuse());
    await wait(60_000);
    expect(streams).toHaveLength(3);

    const loadsBefore = page.requestedUrls().length;
    const active = [{ model: "model-live", provider: "openai", count: 1 }];
    await page.settle(() => streams[2].onmessage({ data: JSON.stringify({ activeRequests: active }) }));
    expect(page.container.textContent).toContain("model-live");
    await wait(1_000);
    expect(page.requestedUrls().length).toBeGreaterThan(loadsBefore);

    await page.settle(() => streams[2].refuse());
    await page.click("model-3");
    await wait(60_000);
    expect(streams.filter(({ readyState }) => readyState === 0)).toHaveLength(1);
  });

  it("stops trying once the page is left", async ({ page }) => {
    let tries = 0;
    vi.stubGlobal(
      "EventSource",
      class {
        static CLOSED = 2;
        readyState = 2;
        constructor() {
          tries += 1;
          queueMicrotask(() => this.onerror());
        }
        close() {}
      },
    );
    await page.open();
    expect(tries).toBe(1);

    await page.leave();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(tries).toBe(1);
  });
});

describe("Usage page filters", () => {
  it("filters by a model picked from By model, and clears it from its chip", async ({ page }) => {
    await page.open();
    expect(page.button("model-8")).toBeUndefined();
    await page.click("All 9 models");
    expect(page.button("model-8")).toBeDefined();

    await page.click("model-3");
    expect(page.lastBreakdownUrl()).toContain("model=model-3");
    expect(page.container.textContent).toContain("Requests to model-3");
    expect(page.button("Model")?.title).toBe("Stop filtering by model");

    await page.click("Model");
    expect(page.lastBreakdownUrl()).not.toContain("model=");
    expect(page.container.textContent).not.toContain("Requests to");
  });

  it("combines a model and a key filter, and clears both at once", async ({ page }) => {
    await page.open();
    await page.click("model-1");
    await page.click("Acme");
    expect(page.lastBreakdownUrl()).toContain("key=id%3Ak1");
    expect(page.container.textContent).toContain("isn't narrowed by key");

    await page.click("Clear all");
    expect(page.lastBreakdownUrl()).not.toMatch(/model=|key=/);
  });

  it("follows a new filter while the feed is paused", async ({ page }) => {
    await page.open();
    await page.click("Pause");
    expect(page.button("Pause")).toBeUndefined();
    await page.click("model-4");
    expect(page.container.querySelector('[data-req="r1-model-4"]')).not.toBeNull();
    expect(page.container.querySelector('[data-req="r1-model-0"]')).toBeNull();
    expect(page.button("Pause")).toBeDefined();
  });

  it("ignores a slow answer for a filter that has since changed", async ({ page }) => {
    await page.open();
    let release;
    const stale = new Promise((resolve) => {
      release = () =>
        resolve({
          ok: true,
          json: async () => ({ totals: {}, chart: [], models: [{ model: "stale-model" }] }),
        });
    });
    page.fetchMock.mockImplementation(async (url) =>
      url.startsWith("/api/usage/breakdown") && url.includes("model=model-5")
        ? stale
        : { ok: true, json: async () => routes(url) },
    );
    await page.click("model-5");
    await page.click("Model");
    await page.settle(release);
    expect(page.button("stale-model")).toBeUndefined();
    expect(page.button("model-5")).toBeDefined();
  });

  it("loads older requests for the chosen model", async ({ page }) => {
    await page.open();
    await page.click("model-2");
    await page.click("Load older requests");
    const older = page.requestedUrls().find((url) => url.includes("page=2"));
    expect(older).toContain("model=model-2");
    expect(page.container.querySelector('[data-req="r2-model-2"]')).not.toBeNull();
  });

  it.for([
    [999_999, "999,999"],
    [1_234_567, "1.2M"],
  ])("shows %i requests as %s", async ([requests, shown], { page }) => {
    page.fetchMock.mockImplementation(async (url) => ({
      ok: true,
      json: async () =>
        url.startsWith("/api/usage/breakdown")
          ? { ...routes(url), totals: { requests } }
          : routes(url),
    }));
    await page.open();
    const label = [...page.container.querySelectorAll("aside div")].find(
      (el) => el.textContent === "Requests",
    );
    const value = label.nextElementSibling;
    expect((value.querySelector("[aria-live]") ?? value).textContent).toBe(shown);
  });

  it("renders Anthropic-style token counts, cache savings, and credits in the live feed", async ({ page }) => {
    page.fetchMock.mockImplementation(async (url) => {
      const u = new URL(url, "http://localhost");
      if (u.pathname === "/api/usage/request-details") {
        return {
          ok: true,
          json: async () => ({
            details: [
              {
                id: "r-anth",
                model: "claude-sonnet-5-5",
                provider: "kiro",
                status: "success",
                timestamp: new Date().toISOString(),
                tokens: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 900, credits: 1.25 },
                cost: 0.05,
                latency: { ttft: 420, total: 5100 },
                pxpipe: { applied: true, savedPct: 18 },
              },
            ],
            pagination: { hasNext: false },
          }),
        };
      }
      return { ok: true, json: async () => routes(url) };
    });
    await page.open();
    const row = page.container.querySelector('[data-req="r-anth"]');
    expect(row).not.toBeNull();
    expect(row.textContent).toContain("claude-sonnet-5-5");
    expect(row.textContent).toContain("900 → 20");
    expect(row.textContent).toContain("1.25 cr");
    expect(row.textContent).toContain("5.1s");
  });

  it("falls back to recent stats requests when logging is off, and shows empty when logging is on with no model matches", async ({ page }) => {
    let anyLoggedDetails = [];
    page.fetchMock.mockImplementation(async (url) => {
      const u = new URL(url, "http://localhost");
      if (u.pathname === "/api/usage/stats") {
        return {
          ok: true,
          json: async () => ({
            recentRequests: [
              { id: "a", model: "model-1", timestamp: "2026-01-01T00:00:00Z" },
              { id: "b", model: "model-2", timestamp: "2026-01-01T00:00:00Z" },
            ],
            activeRequests: [],
            last10Minutes: [],
          }),
        };
      }
      if (u.pathname === "/api/usage/request-details") {
        const isProbe = u.searchParams.get("pageSize") === "1" && !u.searchParams.get("model");
        return {
          ok: true,
          json: async () => ({ details: isProbe ? anyLoggedDetails : [], pagination: { hasNext: false } }),
        };
      }
      return { ok: true, json: async () => routes(url) };
    });
    await page.open();
    await page.click("model-1");
    const rows = [...page.container.querySelectorAll("[data-req]")];
    expect(rows).toHaveLength(1);
    expect(rows[0].textContent).toContain("model-1");
    expect(rows[0].textContent).not.toContain("model-2");

    anyLoggedDetails = [detail("x", "other")];
    await page.click("model-2");
    expect(page.container.querySelectorAll("[data-req]")).toHaveLength(0);
  });
});
