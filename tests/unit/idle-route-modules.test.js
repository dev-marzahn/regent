import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const SHUTDOWN_EVENTS = ["beforeExit", "SIGINT", "SIGTERM", "exit"];
const listenerCounts = () => SHUTDOWN_EVENTS.map((event) => process.listenerCount(event));

beforeEach(() => {
  vi.useFakeTimers();
  vi.resetModules();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("a route module with nothing to do", () => {
  it.each([
    ["request details", () => import("../../src/lib/db/repos/requestDetailsRepo.js")],
    ["sessions", () => import("../../open-sse/utils/sessionManager.js")],
    ["OpenCode", () => import("../../open-sse/executors/opencode.js")],
    ["Kiro replay", () => import("../../open-sse/utils/kiroSessionReplay.js")],
    ["project ids", () => import("../../open-sse/services/projectId.js")],
  ])("%s: loading it leaves no process listener and no timer", async (_name, load) => {
    const before = listenerCounts();
    await load();
    expect(listenerCounts()).toEqual(before);
    expect(vi.getTimerCount()).toBe(0);
  });
});

describe("a project id fetch", () => {
  const LIMIT_MS = 2 * 60 * 1000;

  it("is aborted at its time limit without another request", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const signals = [];
    vi.stubGlobal("fetch", (_url, { signal }) => {
      signals.push(signal);
      return new Promise((_resolve, reject) => {
        signal.addEventListener("abort", () => reject(signal.reason));
      });
    });
    const { getProjectIdForConnection } = await import("../../open-sse/services/projectId.js");

    const stuck = getProjectIdForConnection("stuck", "token");
    await vi.advanceTimersByTimeAsync(LIMIT_MS - 1);
    expect(signals[0].aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(1);

    expect(signals[0].aborted).toBe(true);
    expect(await stuck).toBeNull();
    expect(vi.getTimerCount()).toBe(0);
  });

  it("leaves no timer once it has answered", async () => {
    vi.stubGlobal("fetch", async () => Response.json({ cloudaicompanionProject: "demo-project" }));
    const { getProjectIdForConnection } = await import("../../open-sse/services/projectId.js");

    expect(await getProjectIdForConnection("answered", "token")).toBe("demo-project");
    expect(vi.getTimerCount()).toBe(0);
  });
});
