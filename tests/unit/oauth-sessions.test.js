import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { createSessionStore } from "../../src/lib/oauth/utils/oauthSessions.js";

const TTL_MS = 1000;

describe("oauth session store", () => {
  let store;

  beforeEach(() => {
    vi.useFakeTimers();
    store = createSessionStore({ ttlMs: TTL_MS });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("stores a pending entry and returns it on read", () => {
    store.register("a", { nonce: "n" });
    expect(store.get("a")).toMatchObject({ nonce: "n", status: "pending" });
  });

  it("drops an entry on read once it expired", () => {
    store.register("a", {});
    vi.advanceTimersByTime(TTL_MS + 1);
    expect(store.get("a")).toBeNull();
    expect(store.claim("a")).toBeNull();
  });

  it("prunes expired entries when another one registers", () => {
    store.register("old", {});
    vi.advanceTimersByTime(TTL_MS + 1);
    store.register("new", {});
    expect(store.openCount()).toBe(1);
  });

  it("hands a pending entry to one claimer only", () => {
    store.register("a", {});
    expect(store.claim("a")).not.toBeNull();
    expect(store.claim("a")).toBeNull();
  });

  it("lets a released entry be claimed again", () => {
    const entry = store.register("a", {});
    store.claim("a");
    store.release(entry);
    expect(store.claim("a")).toBe(entry);
  });

  it("consumes an entry once", () => {
    store.register("a", { nonce: "n" });
    expect(store.consume("a")).toMatchObject({ nonce: "n" });
    expect(store.consume("a")).toBeNull();
  });

  it("does not consume an expired entry", () => {
    store.register("a", {});
    vi.advanceTimersByTime(TTL_MS + 1);
    expect(store.consume("a")).toBeNull();
  });

  it("counts only pending and exchanging entries", () => {
    const done = store.register("done", {});
    store.register("pending", {});
    store.register("exchanging", {});
    store.claim("exchanging");
    done.status = "done";
    expect(store.openCount()).toBe(2);
  });

  it("ignores empty keys", () => {
    expect(store.get(null)).toBeNull();
    expect(store.claim("")).toBeNull();
    expect(store.consume(undefined)).toBeNull();
  });
});
