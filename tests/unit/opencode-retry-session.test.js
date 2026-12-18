import { describe, it, expect, vi, beforeEach, afterEach } from "vite-plus/test";

const { fetchMock } = vi.hoisted(() => ({ fetchMock: vi.fn() }));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

vi.mock("../../open-sse/services/opencodeTlsClient.js", () => ({
  opencodeTlsFetch: (...args) => fetchMock(...args),
  OpencodeTlsUnavailableError: class extends Error {},
}));

vi.mock("../../open-sse/utils/opencodeCliRunner.js", () => ({
  findOpencodeBinary: () => null,
  formatOpencodeCliPrompt: () => "",
  executeOpencodeCli: vi.fn(),
}));

const { OpenCodeExecutor, forgetOpencodeSession } =
  await import("../../open-sse/executors/opencode.js");

const OVERLOAD = JSON.stringify({
  error: {
    type: "server_error",
    message: "The inference service is overloaded. Please try again later.",
  },
});

const FREE_USAGE = JSON.stringify({
  type: "error",
  error: {
    type: "FreeUsageLimitError",
    message: "Free usage limit reached. Please try again later.",
  },
});

function upstream(status, body) {
  return new Response(body, { status, headers: { "content-type": "application/json" } });
}

function sessionOfCall(call) {
  return call[1]?.headers?.["x-opencode-session"];
}

async function run(executor, log, credentials = {}, extra = {}) {
  const pending = executor.execute({
    model: "deepseek-v4.1-flash-free",
    body: { messages: [{ role: "user", content: "say OK" }] },
    stream: true,
    credentials,
    log,
    ...extra,
  });
  await vi.advanceTimersByTimeAsync(60_000);
  return pending;
}

describe("OpenCodeExecutor overload retry", () => {
  beforeEach(() => {
    fetchMock.mockReset();
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("retries transient free-lane 429 overload responses and returns the recovered stream", async () => {
    fetchMock
      .mockResolvedValueOnce(upstream(429, OVERLOAD))
      .mockResolvedValueOnce(upstream(429, OVERLOAD))
      .mockResolvedValueOnce(upstream(200, "data: ok\n\n"));
    const log = { debug: vi.fn() };

    const result = await run(new OpenCodeExecutor("opencode", {}), log);

    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.response.status).toBe(200);
    expect(await result.response.text()).toBe("data: ok\n\n");
    expect(log.debug).toHaveBeenCalledWith("RETRY", expect.stringContaining("overload"));
  });

  it("stops after eight attempts and hands the last 429 body back intact", async () => {
    fetchMock.mockImplementation(async () => upstream(429, OVERLOAD));

    const result = await run(new OpenCodeExecutor("opencode", {}));

    expect(fetchMock).toHaveBeenCalledTimes(8);
    expect(result.response.status).toBe(429);
    expect(await result.response.text()).toBe(OVERLOAD);
  });

  it("does not retry a free-tier quota 429 or other upstream 5xx failures", async () => {
    fetchMock.mockResolvedValueOnce(upstream(429, FREE_USAGE));
    const quota = await run(new OpenCodeExecutor("opencode", {}));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(quota.response.status).toBe(429);

    fetchMock.mockReset();
    fetchMock.mockResolvedValueOnce(upstream(500, '{"error":"boom"}'));
    const serverErr = await run(new OpenCodeExecutor("opencode", {}));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(serverErr.response.status).toBe(500);
  });

  it("stops immediately when already aborted and aborts during backoff", async () => {
    fetchMock.mockResolvedValueOnce(upstream(429, OVERLOAD));
    const preAborted = new AbortController();
    preAborted.abort();
    const res = await new OpenCodeExecutor("opencode", {}).execute({
      model: "deepseek-v4.1-flash-free",
      body: { messages: [{ role: "user", content: "say OK" }] },
      stream: true,
      credentials: {},
      signal: preAborted.signal,
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.response.status).toBe(429);

    fetchMock.mockReset();
    fetchMock.mockResolvedValue(upstream(429, OVERLOAD));
    const controller = new AbortController();
    const pending = new OpenCodeExecutor("opencode", {}).execute({
      model: "deepseek-v4.1-flash-free",
      body: { messages: [{ role: "user", content: "say OK" }] },
      stream: true,
      credentials: {},
      signal: controller.signal,
    });
    const settled = pending.then(
      () => "resolved",
      (e) => e.name,
    );
    await vi.advanceTimersByTimeAsync(100);
    controller.abort();
    await vi.advanceTimersByTimeAsync(0);

    expect(await settled).toBe("AbortError");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("OpenCodeExecutor session invalidation", () => {
  let creds;
  let n = 0;

  beforeEach(() => {
    fetchMock.mockReset();
    vi.useFakeTimers();
    creds = { rawHeaders: { authorization: `Bearer test-${n++}` } };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("reuses one stable session across successful requests and overload retries", async () => {
    fetchMock
      .mockResolvedValueOnce(upstream(429, OVERLOAD))
      .mockResolvedValueOnce(upstream(200, "data: ok\n\n"))
      .mockResolvedValueOnce(upstream(200, "data: ok\n\n"));
    const executor = new OpenCodeExecutor("opencode", {});

    await run(executor, undefined, creds);
    await run(executor, undefined, creds);

    const sessions = fetchMock.mock.calls.map(sessionOfCall);
    expect(sessions[0]).toMatch(/^ses_/);
    expect(new Set(sessions).size).toBe(1);
  });

  it.each([
    ["429 FreeUsageLimitError", 429, FREE_USAGE],
    ["403 FreeTierError", 403, '{"type":"error","error":{"type":"FreeTierError"}}'],
  ])("drops the session after %s so the next request re-mints", async (_label, status, body) => {
    fetchMock
      .mockResolvedValueOnce(upstream(status, body))
      .mockResolvedValueOnce(upstream(200, "data: ok\n\n"));
    const executor = new OpenCodeExecutor("opencode", {});

    const first = await run(executor, undefined, creds);
    expect(first.response.status).toBe(status);
    await run(executor, undefined, creds);

    const [a, b] = fetchMock.mock.calls.map(sessionOfCall);
    expect(b).toMatch(/^ses_/);
    expect(b).not.toBe(a);
  });

  it("drops translated per-conversation sessions while preserving client-supplied native sessions", async () => {
    fetchMock
      .mockResolvedValueOnce(upstream(429, FREE_USAGE))
      .mockResolvedValueOnce(upstream(200, "data: ok\n\n"));
    const executor = new OpenCodeExecutor("opencode", {});
    const convo = { ...creds, rawHeaders: { ...creds.rawHeaders, "x-session-id": `conv-${n}` } };

    await run(executor, undefined, convo, { providerSessionId: `conv-${n}` });
    await run(executor, undefined, convo, { providerSessionId: `conv-${n}` });

    const [a, b] = fetchMock.mock.calls.map(sessionOfCall);
    expect(b).not.toBe(a);

    fetchMock.mockReset();
    const native = "ses_0123456789abABCDEFGHIJKLMN";
    fetchMock.mockImplementation(async () => upstream(429, FREE_USAGE));
    const nativeCreds = { rawHeaders: { "x-opencode-session": native } };
    await run(executor, undefined, nativeCreds);
    await run(executor, undefined, nativeCreds);

    expect(fetchMock.mock.calls.map(sessionOfCall)).toEqual([native, native]);
    expect(forgetOpencodeSession("ses_unknown")).toBe(false);
    expect(forgetOpencodeSession(undefined)).toBe(false);
  });
});
