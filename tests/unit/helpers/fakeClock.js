import { vi } from "vite-plus/test";

function installDelayTracker() {
  const fakeSetTimeout = globalThis.setTimeout;
  const fakeClearTimeout = globalThis.clearTimeout;
  const pendingDelays = new Map();
  globalThis.setTimeout = (fn, delay = 0, ...args) => {
    const id = fakeSetTimeout(
      (...cbArgs) => {
        pendingDelays.delete(id);
        return fn(...cbArgs);
      },
      delay,
      ...args,
    );
    pendingDelays.set(id, Number(delay) || 0);
    return id;
  };
  globalThis.clearTimeout = (id) => {
    pendingDelays.delete(id);
    return fakeClearTimeout(id);
  };
  return {
    nextShortDelay(maxTimerMs) {
      let min = Infinity;
      for (const ms of pendingDelays.values()) {
        if (ms <= maxTimerMs && ms < min) min = ms;
      }
      return min === Infinity ? null : min;
    },
    restore() {
      globalThis.setTimeout = fakeSetTimeout;
      globalThis.clearTimeout = fakeClearTimeout;
    },
  };
}

export async function settleUnderFakeClock(run, maxTimerMs = 10_000) {
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  const tracker = installDelayTracker();
  try {
    let settled = false;
    const pending = Promise.resolve()
      .then(run)
      .finally(() => {
        settled = true;
      });
    pending.catch(() => {});
    while (!settled) {
      await new Promise((r) => setImmediate(r));
      const delay = tracker.nextShortDelay(maxTimerMs);
      if (!settled && delay !== null) {
        await vi.advanceTimersByTimeAsync(delay);
      }
    }
    return await pending;
  } finally {
    tracker.restore();
    vi.useRealTimers();
  }
}
