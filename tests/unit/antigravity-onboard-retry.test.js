import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import antigravity from "../../src/lib/oauth/providers/antigravity.js";
import { ANTIGRAVITY_CONFIG } from "../../src/lib/oauth/constants/oauth.js";
import { getProjectIdForConnection, removeConnection } from "../../open-sse/services/projectId.js";

const json = (body, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });

const onboarded = (projectId) => json({ done: true, response: { cloudaicompanionProject: { id: projectId } } });
const transportTimeout = () => Promise.reject(new DOMException("The operation timed out", "TimeoutError"));

function stubUpstream(onboardAnswers) {
  const onboardCalls = [];
  vi.stubGlobal("fetch", vi.fn((url) => {
    const target = String(url);
    if (target.startsWith(ANTIGRAVITY_CONFIG.userInfoUrl)) return Promise.resolve(json({ email: "demo@example.com" }));
    if (target === ANTIGRAVITY_CONFIG.loadCodeAssistEndpoint || target.endsWith(":loadCodeAssist")) {
      return Promise.resolve(json({}));
    }
    onboardCalls.push(target);
    return onboardAnswers[Math.min(onboardCalls.length, onboardAnswers.length) - 1]();
  }));
  return onboardCalls;
}

async function settle(promise) {
  const result = promise.then((value) => ({ value }));
  await vi.advanceTimersByTimeAsync(120_000);
  return (await result).value;
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.spyOn(Math, "random").mockReturnValue(0);
  vi.spyOn(console, "log").mockImplementation(() => {});
  vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  removeConnection("onboard-retry");
});

describe("Antigravity onboarding retry policy", () => {
  it.each([
    ["sign-in", async () => (await settle(antigravity.postExchange({ access_token: "tok" }))).projectId],
    ["request path", () => settle(getProjectIdForConnection("onboard-retry", "tok", "antigravity"))],
  ])("%s retries a transport timeout and then takes the project", async (_name, run) => {
    const calls = stubUpstream([transportTimeout, () => Promise.resolve(onboarded("demo-project"))]);
    await expect(run()).resolves.toBe("demo-project");
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["sign-in", async () => (await settle(antigravity.postExchange({ access_token: "tok" }))).projectId],
    ["request path", () => settle(getProjectIdForConnection("onboard-retry", "tok", "antigravity"))],
  ])("%s retries a 503 and then takes the project", async (_name, run) => {
    const calls = stubUpstream([() => Promise.resolve(json({}, 503)), () => Promise.resolve(onboarded("demo-project"))]);
    await expect(run()).resolves.toBe("demo-project");
    expect(calls).toHaveLength(2);
  });

  it.each([
    ["sign-in", async () => (await settle(antigravity.postExchange({ access_token: "tok" }))).projectId],
    ["request path", () => settle(getProjectIdForConnection("onboard-retry", "tok", "antigravity"))],
  ])("%s stops on a permanent 403 without retrying", async (_name, run) => {
    const calls = stubUpstream([() => Promise.resolve(json({}, 403))]);
    expect(await run()).toBeFalsy();
    expect(calls).toHaveLength(1);
  });
});
