// @vitest-environment happy-dom
import React, { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import ConnectionRow from "@/app/(dashboard)/dashboard/providers/[id]/ConnectionRow";
import ModelRow from "@/app/(dashboard)/dashboard/providers/[id]/ModelRow";
import { ProxyPoolsWorkbench } from "@/app/(dashboard)/dashboard/proxy-pools/workbench/ProxyPoolsWorkbench";
import { RouteTraceView } from "@/app/(dashboard)/dashboard/usage/live/RouteTrace";
import { FrameSlotsProvider } from "@/ui/frame/slots";
import { STATUS } from "@/ui/status";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace: vi.fn(), push: vi.fn() }),
  usePathname: () => "/dashboard/proxy-pools",
  useSearchParams: () => new URLSearchParams("pool=p1"),
}));

const h = React.createElement;
const noop = () => {};
globalThis.IS_REACT_ACT_ENVIRONMENT = true;

let host;
let root;

beforeEach(() => {
  host = document.createElement("div");
  document.body.appendChild(host);
  root = createRoot(host);
});

afterEach(async () => {
  await act(async () => root.unmount());
  host.remove();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

const render = (el) => act(async () => root.render(el));
const expectPending = (row, words) => {
  expect(row.querySelector(`.${STATUS.pending.dot}`)).not.toBeNull();
  expect(row.querySelector(`.${STATUS.ok.dot}`)).toBeNull();
  expect(row.textContent.toLowerCase()).toContain(words);
};

describe("in-flight rows show the pending mark with words", () => {
  it("shows a retest of a model that passed before", async () => {
    await render(
      h(ModelRow, {
        model: { id: "gpt-9" },
        fullModel: "openai/gpt-9",
        onCopy: noop,
        testStatus: "ok",
        isTesting: true,
      }),
    );
    expectPending(host, "testing");
  });

  it("shows a healthy account while it is tested", async () => {
    await render(
      h(ConnectionRow, {
        connection: { id: "c1", name: "Work", priority: 1, testStatus: "active" },
        oneByOneStatus: { state: "testing" },
        onMoveUp: noop,
        onMoveDown: noop,
        onToggleActive: noop,
        onUpdateProxy: noop,
        onEdit: noop,
        onDelete: noop,
      }),
    );
    expectPending(host, "testing");
  });

  it("shows an attempt whose stream is still open, although its status code is in", async () => {
    await render(
      h(RouteTraceView, {
        trace: {
          id: "t1",
          attempts: [{ index: 0, provider: "openai", status: "streaming", statusCode: 200 }],
          outcome: { status: "ok" },
        },
      }),
    );
    expectPending(host.querySelector("li"), "streaming");
  });

  it("shows a reachable proxy pool while its test runs", async () => {
    const pool = {
      id: "p1",
      name: "Berlin",
      proxyUrl: "http://proxy.test:8080",
      isActive: true,
      testStatus: "active",
    };
    vi.stubGlobal("fetch", (url) =>
      String(url).endsWith("/test")
        ? new Promise(noop)
        : Promise.resolve({ ok: true, json: async () => ({ proxyPools: [pool] }) }),
    );
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await render(h(FrameSlotsProvider, null, h(ProxyPoolsWorkbench)));
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(host.querySelector(`[data-id="p1"] .${STATUS.ok.dot}`)).not.toBeNull();

    const test = [...host.querySelectorAll("button")].find((b) => b.textContent.includes("Test"));
    await act(async () => test.click());
    expectPending(host.querySelector('[data-id="p1"]'), "testing");
  });
});
