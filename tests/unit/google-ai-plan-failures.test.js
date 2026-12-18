import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";
import {
  completed,
  executor,
  fetchMock,
  jsonUpstream,
  partsOf,
  readChunks,
  run,
  textStep,
  upstream,
} from "./google-ai-plan-fixtures.js";

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: vi.fn() }));

beforeEach(() => fetchMock.mockReset());

describe("google-ai-plan upstream failures", () => {
  it("returns non-ok upstream responses untouched", async () => {
    fetchMock.mockResolvedValue(jsonUpstream({ error: { message: "bad request" } }, 400));
    const { response } = await run();
    expect(response.status).toBe(400);
    expect(await response.json()).toEqual({ error: { message: "bad request" } });
  });

  it("returns an ok response without a body untouched", async () => {
    fetchMock.mockResolvedValue(new Response(null, { status: 204 }));
    const { response } = await run();
    expect(response.status).toBe(204);
  });
});

describe("google-ai-plan permission propagation retries", () => {
  const propagation = () =>
    jsonUpstream(
      { error: { message: "The propagation of the new permission may take a few minutes." } },
      403,
    );

  beforeEach(() => vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] }));
  afterEach(() => vi.useRealTimers());

  it("retries a 403 caused by propagation after the first backoff", async () => {
    fetchMock
      .mockResolvedValueOnce(propagation())
      .mockResolvedValueOnce(upstream([textStep(0, "ok"), completed()]));

    const pending = run();
    await vi.advanceTimersByTimeAsync(1_999);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(1);
    const { response } = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(partsOf(await readChunks(response))).toEqual([{ text: "ok" }]);
  });

  it("walks the backoff schedule and gives up after four retries", async () => {
    fetchMock.mockImplementation(async () => propagation());

    const pending = run();
    for (const delay of [2_000, 4_000, 8_000, 15_000]) await vi.advanceTimersByTimeAsync(delay);
    const { response } = await pending;

    expect(fetchMock).toHaveBeenCalledTimes(5);
    expect(response.status).toBe(403);
  });

  it("does not retry a 403 that is not about propagation", async () => {
    fetchMock.mockResolvedValue(jsonUpstream({ error: { message: "not eligible" } }, 403));
    const { response } = await run();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(403);
  });

  it("computes no delay for other statuses", async () => {
    expect(await executor.computeRetryDelay(new Response("", { status: 500 }), 1)).toBeNull();
  });

  it("vetoes retries past the schedule", async () => {
    expect(await executor.computeRetryDelay(propagation(), 5)).toBe(false);
  });

  it("vetoes retries when the body cannot be read", async () => {
    const unreadable = {
      status: 403,
      clone: () => ({ text: () => Promise.reject(new Error("gone")) }),
    };
    expect(await executor.computeRetryDelay(unreadable, 1)).toBe(false);
  });
});

describe("google-ai-plan error parsing", () => {
  const parse = (status, body, headers = {}) =>
    executor.parseError(
      { status, headers: new Headers(headers) },
      typeof body === "string" ? body : JSON.stringify(body),
    );
  const quotaFailure = (quotaId, quotaValue) => ({
    "@type": "type.googleapis.com/google.rpc.QuotaFailure",
    violations: [{ quotaId, ...(quotaValue === undefined ? {} : { quotaValue }) }],
  });
  const retryInfo = (retryDelay) => ({
    "@type": "type.googleapis.com/google.rpc.RetryInfo",
    retryDelay,
  });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-06-01T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it("reports a monthly allowance with the reset time from the retry info", () => {
    const result = parse(429, {
      error: {
        message: "You have reached your monthly limit.",
        details: [retryInfo("3600.5s")],
      },
    });
    expect(result).toEqual({
      status: 429,
      message:
        "You've reached your monthly Google AI Ultra plan allowance in third-party apps. Every plan model shares it.",
      resetsAtMs: Date.now() + 3_600_500,
    });
  });

  it("takes the reset time from a retry-after seconds header", () => {
    const result = parse(
      429,
      { error: { message: "reached today's limit" } },
      { "retry-after": "900" },
    );
    expect(result.resetsAtMs).toBe(Date.now() + 900_000);
  });

  it("takes the reset time from a retry-after date header", () => {
    const result = parse(
      429,
      { error: { message: "reached today's limit" } },
      { "retry-after": "Mon, 01 Jun 2026 13:00:00 GMT" },
    );
    expect(result.resetsAtMs).toBe(Date.now() + 3_600_000);
  });

  it("omits the reset time for a short wait and an unreadable retry-after", () => {
    expect(
      parse(429, { error: { message: "reached today's limit" } }, { "retry-after": "10" }),
    ).not.toHaveProperty("resetsAtMs");
    expect(
      parse(429, { error: { message: "reached today's limit" } }, { "retry-after": "soon" }),
    ).not.toHaveProperty("resetsAtMs");
    expect(
      parse(
        429,
        { error: { message: "reached today's limit" } },
        { "retry-after": "Mon, 01 Jun 2026 11:00:00 GMT" },
      ),
    ).not.toHaveProperty("resetsAtMs");
  });

  it("treats an allowance quota id as an allowance", () => {
    const result = parse(429, {
      error: { message: "quota", details: [quotaFailure("GenerateContentPerDayPerUser", "100")] },
    });
    expect(result.message).toContain("monthly Google AI Ultra plan allowance");
  });

  it("treats a long retry delay as an allowance", () => {
    const result = parse(429, { error: { message: "slow", details: [retryInfo("600s")] } });
    expect(result.message).toContain("allowance");
    expect(result.resetsAtMs).toBe(Date.now() + 600_000);
  });

  it("treats a sanitized per-month rate limit as an allowance", () => {
    const result = parse(
      429,
      "Rate limit exceeded for model gemini-4-neon (limit: 50 tokens per month)",
    );
    expect(result.message).toContain("allowance");
  });

  it.each([
    ["a zero sanitized limit", "Rate limit exceeded (limit: 0 requests per day)"],
    [
      "a zero quota value",
      { error: { message: "quota", details: [quotaFailure("SomeQuota", 0)] } },
    ],
    ["an upgrade-only message", { error: { message: "Please upgrade your tier to continue." } }],
  ])("reports the model as unavailable for %s", (_name, body) => {
    expect(parse(429, body)).toEqual({
      status: 400,
      message:
        "This model or feature isn't available on the Google AI Ultra plan. Switch to another Gemini model.",
    });
  });

  it("keeps an upgrade message with a retry hint as a burst limit", () => {
    const result = parse(429, { error: { message: "Upgrade your tier or retry in 5 seconds." } });
    expect(result).toEqual({
      status: 429,
      message: "Google is limiting requests right now: Upgrade your tier or retry in 5 seconds.",
    });
  });

  it("keeps an allowance text with a zero quota as an allowance", () => {
    const result = parse(429, {
      error: {
        message: "You have reached your monthly limit",
        details: [quotaFailure("Month", 0)],
      },
    });
    expect(result.message).toContain("allowance");
  });

  it("falls back to the first violation and ignores blank quota values", () => {
    const result = parse(429, {
      error: { message: "quota", details: [quotaFailure("Burst", "  ")] },
    });
    expect(result.message).toBe("Google is limiting requests right now: quota");
  });

  it("reports a burst limit for a plain 429", () => {
    expect(parse(429, { error: { message: "Too many requests" } }).message).toBe(
      "Google is limiting requests right now: Too many requests",
    );
  });

  it("explains a missing consent scope", () => {
    expect(
      parse(403, { error: { message: "Request had insufficient authentication scopes." } }),
    ).toEqual({
      status: 403,
      message:
        "The Google AI Ultra plan access was not granted for this Google account. Reconnect and approve access.",
    });
    expect(
      parse(403, {
        error: { message: "denied", details: [{ reason: "ACCESS_TOKEN_SCOPE_INSUFFICIENT" }] },
      }).status,
    ).toBe(403);
  });

  it("reports propagation as a temporary 503", () => {
    expect(
      parse(403, {
        error: { message: "The propagation of the new permission may take a few minutes." },
      }),
    ).toEqual({
      status: 503,
      message:
        "Google is still enabling the Google AI Ultra plan for this account. Try again in a minute.",
    });
  });

  it("reports an ineligible account for a generic 403", () => {
    expect(parse(403, { error: { message: "Permission denied" } })).toEqual({
      status: 403,
      message:
        "This Google account doesn't have an eligible Google AI Ultra plan (https://ai.dev/ultra).",
    });
  });

  it("passes configuration problems through unchanged", () => {
    expect(parse(403, { error: { message: "SERVICE_DISABLED for project" } })).toEqual({
      status: 403,
      message: "SERVICE_DISABLED for project",
    });
  });

  it("explains plan limitations and unsupported regions", () => {
    expect(
      parse(400, { error: { message: "This is not supported for per-user quota." } }).message,
    ).toContain("isn't available on the Google AI Ultra plan");
    expect(
      parse(400, { error: { message: "These tools aren't supported for this request." } }).message,
    ).toContain("isn't available on the Google AI Ultra plan");
    expect(
      parse(400, { error: { message: "User location is not supported for the API use." } }),
    ).toEqual({
      status: 400,
      message:
        "Gemini API access isn't available in your region (User location is not supported for the API use.)",
    });
  });

  it("falls back to the raw message for other statuses", () => {
    expect(parse(400, { error: { message: "bad field" } })).toEqual({
      status: 400,
      message: "bad field",
    });
    expect(parse(500, { error: "plain string error" })).toEqual({
      status: 500,
      message: "plain string error",
    });
    expect(parse(502, [{ error: { message: "from array" } }])).toEqual({
      status: 502,
      message: "from array",
    });
    expect(parse(502, "upstream exploded")).toEqual({ status: 502, message: "upstream exploded" });
    expect(parse(500, "")).toEqual({ status: 500, message: "HTTP 500" });
    expect(executor.parseError({ status: 500, headers: new Headers() }, undefined)).toEqual({
      status: 500,
      message: "HTTP 500",
    });
  });
});
