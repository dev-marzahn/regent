import { describe, expect, it } from "vite-plus/test";
import { settleUnderFakeClock } from "./helpers/fakeClock.js";

describe("settleUnderFakeClock", () => {
  it("fires timers up to maxTimerMs, leaves a 60s timer pending, and restores global timers", async () => {
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;
    let shortFired = false;
    let longFired = false;

    const result = await settleUnderFakeClock(async () => {
      setTimeout(() => {
        longFired = true;
      }, 60_000);
      await new Promise((resolve) => {
        setTimeout(() => {
          shortFired = true;
          resolve();
        }, 100);
      });
      return "done";
    });

    expect(result).toBe("done");
    expect(shortFired).toBe(true);
    expect(longFired).toBe(false);
    expect(globalThis.setTimeout).toBe(realSetTimeout);
    expect(globalThis.clearTimeout).toBe(realClearTimeout);
  });

  it("restores global timers when the callback rejects", async () => {
    const realSetTimeout = globalThis.setTimeout;
    const realClearTimeout = globalThis.clearTimeout;

    await expect(
      settleUnderFakeClock(async () => {
        throw new Error("boom");
      }),
    ).rejects.toThrow("boom");

    expect(globalThis.setTimeout).toBe(realSetTimeout);
    expect(globalThis.clearTimeout).toBe(realClearTimeout);
  });
});
