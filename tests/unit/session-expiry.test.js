import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import { stableSessionId, translateSessionId } from "../../open-sse/executors/opencode.js";
import { applyKiroSessionReplay } from "../../open-sse/utils/kiroSessionReplay.js";
import {
  deriveSessionId,
  resolveContinuationId,
  resolveSessionId,
} from "../../open-sse/utils/sessionManager.js";
import { SessionStore } from "../../open-sse/utils/sessionStore.js";

const HOUR_MS = 60 * 60 * 1000;
const userMessage = (content) => ({ userInputMessage: { content, modelId: "m" } });
const assistantTurn = { messages: [{ role: "assistant", content: "a".repeat(80) }] };

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
});

describe("session expiry", () => {
  it.each([
    ["connection", () => deriveSessionId("expiry")],
    [
      "conversation",
      () => resolveSessionId({ body: assistantTurn, connectionId: "expiry", scope: "codex" }),
    ],
    ["continuation", () => resolveContinuationId({ sessionId: "expiry", scope: "kiro" })],
    ["OpenCode account", () => stableSessionId({ connectionId: "expiry" })],
    ["translated OpenCode", () => translateSessionId("expiry")],
  ])("a %s session keeps its id while used and gets a new one once idle", (_name, sessionId) => {
    const first = sessionId();
    vi.advanceTimersByTime(1.5 * HOUR_MS);
    expect(sessionId()).toBe(first);
    vi.advanceTimersByTime(1.5 * HOUR_MS);
    expect(sessionId()).toBe(first);

    vi.setSystemTime(Date.now() + 2 * HOUR_MS + 1);
    expect(sessionId()).not.toBe(first);
  });

  it("a Kiro conversation is replayed while used and rebuilt once idle", () => {
    const nextTurn = () =>
      applyKiroSessionReplay({
        conversationId: "expiry",
        modelId: "m",
        history: [userMessage("hello")],
        currentMessage: userMessage("more"),
      }).replayed;

    expect(nextTurn()).toBe(false);
    vi.advanceTimersByTime(1.5 * HOUR_MS);
    expect(nextTurn()).toBe(true);
    vi.advanceTimersByTime(1.5 * HOUR_MS);
    expect(nextTurn()).toBe(true);

    vi.setSystemTime(Date.now() + 2 * HOUR_MS + 1);
    expect(nextTurn()).toBe(false);
  });

  it("requests for one session remove the expired sessions of others", () => {
    const store = new SessionStore(10);
    store.set("idle", "idle-session");
    vi.advanceTimersByTime(HOUR_MS);
    store.set("busy", "busy-session");
    vi.advanceTimersByTime(HOUR_MS + 1);

    expect(store.get("busy")).toBe("busy-session");
    expect(store.deleteValue("idle-session")).toBe(false);
  });

  it("an idle session is not reused after the clock was set back", () => {
    const store = new SessionStore(10);
    store.set("before", "session-before");
    vi.setSystemTime(Date.now() - HOUR_MS);
    store.set("after", "session-after");
    vi.setSystemTime(Date.now() + 2 * HOUR_MS + 1);

    expect(store.get("after")).toBeUndefined();
    expect(store.get("before")).toBe("session-before");
  });

  it("a full store drops the session unused for longest", () => {
    const store = new SessionStore(2);
    store.set("a", "session-a");
    store.set("b", "session-b");
    store.get("a");
    store.set("c", "session-c");

    expect(store.get("a")).toBe("session-a");
    expect(store.get("b")).toBeUndefined();
    expect(store.get("c")).toBe("session-c");
  });
});
