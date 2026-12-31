import { describe, it, expect, vi, beforeEach, afterEach, onTestFinished } from "vite-plus/test";

describe("undici keep-alive dead-socket protection & fresh-socket retry", () => {
  const savedEnv = { ...process.env };

  beforeEach(() => {
    vi.resetModules();
    process.env = { ...savedEnv };
    delete process.env.FETCH_KEEPALIVE_TIMEOUT_MS;
    delete process.env.FETCH_FRESH_RETRY;
    delete process.env.HTTPS_PROXY;
    delete process.env.https_proxy;
    delete process.env.HTTP_PROXY;
    delete process.env.http_proxy;
    delete process.env.ALL_PROXY;
    delete process.env.all_proxy;
  });

  afterEach(() => {
    process.env = { ...savedEnv };
    vi.doUnmock("undici");
  });

  it("keeps the existing 4s default, clamps keepAliveMaxTimeout, and honors FETCH_KEEPALIVE_TIMEOUT_MS", async () => {
    const { resolveKeepAliveTimeouts } = await import("../../open-sse/config/runtimeConfig.js");

    expect(resolveKeepAliveTimeouts()).toEqual({
      keepAliveTimeout: 4_000,
      keepAliveMaxTimeout: 4_000,
    });

    process.env.FETCH_KEEPALIVE_TIMEOUT_MS = "1";
    expect(resolveKeepAliveTimeouts()).toEqual({
      keepAliveTimeout: 1,
      keepAliveMaxTimeout: 1,
    });
  });

  it("shares the direct dispatcher and makes a new one for each fresh request", async () => {
    const {
      getDirectDispatcher,
      getFreshRetryDispatcher,
      resetDirectDispatchersForTests,
    } = await import("../../open-sse/utils/proxyFetch.js");
    resetDirectDispatchersForTests();

    const direct1 = await getDirectDispatcher(false);
    const direct2 = await getDirectDispatcher(false);
    const fresh1 = await getFreshRetryDispatcher(false);
    const fresh2 = await getFreshRetryDispatcher(false);

    expect(direct1).not.toBeNull();
    expect(direct1).toBe(direct2);
    expect(new Set([direct1, fresh1, fresh2]).size).toBe(3);
  });

  it("classifies only provable dead-socket errors and excludes aborts/DNS/TLS/bare fetch failed", async () => {
    const { isStaleSocketError } = await import("../../open-sse/utils/proxyFetch.js");

    expect(isStaleSocketError(Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }))).toBe(true);
    expect(isStaleSocketError(Object.assign(new Error("fetch failed"), { cause: { code: "ECONNRESET" } }))).toBe(true);
    expect(isStaleSocketError(Object.assign(new Error("fetch failed"), { cause: { code: "EPIPE" } }))).toBe(true);
    // A headers timeout means the upstream already has the whole request (and may be
    // generating it): replaying would run and bill the completion twice.
    expect(isStaleSocketError(Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_HEADERS_TIMEOUT", message: "Headers Timeout Error" } }))).toBe(false);
    expect(isStaleSocketError(Object.assign(new Error("fetch failed"), { cause: new Error("other side closed") }))).toBe(true);
    expect(isStaleSocketError(new Error("socket hang up"))).toBe(true);

    // A bare "fetch failed" with no code is ambiguous: the upstream may already have the
    // request, so replaying it could double-charge. Never treat it as a stale socket.
    expect(isStaleSocketError(new TypeError("fetch failed"))).toBe(false);
    expect(isStaleSocketError(Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_INVALID_ARG" } }))).toBe(false);
    expect(isStaleSocketError(Object.assign(new Error("aborted"), { name: "AbortError", cause: { code: "UND_ERR_SOCKET" } }))).toBe(false);
    expect(isStaleSocketError(Object.assign(new Error("fetch failed"), { cause: { code: "ENOTFOUND" } }))).toBe(false);
    expect(isStaleSocketError(Object.assign(new Error("fetch failed"), { cause: { code: "SELF_SIGNED_CERT_IN_CHAIN" } }))).toBe(false);
    expect(isStaleSocketError(null)).toBe(false);
  });

  it("replays once on the fresh-socket dispatcher when a pooled socket dies", async () => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }))
      .mockResolvedValueOnce({ status: 200, ok: true });
    vi.doMock("undici", async () => {
      const actual = await vi.importActual("undici");
      return { ...actual, fetch: fetchMock };
    });

    const {
      proxyAwareFetch,
      getDirectDispatcher,
      resetDirectDispatchersForTests,
    } = await import("../../open-sse/utils/proxyFetch.js");
    resetDirectDispatchersForTests();

    const res = await proxyAwareFetch("https://integrate.api.nvidia.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: "Bearer nvapi-test" },
      body: "{}",
    });

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const directDispatcher = await getDirectDispatcher(false);

    expect(fetchMock.mock.calls[0][1].dispatcher).toBe(directDispatcher);
    expect(fetchMock.mock.calls[1][1].dispatcher).toBeInstanceOf((await import("undici")).Agent);
    expect(fetchMock.mock.calls[1][1].dispatcher).not.toBe(directDispatcher);
    expect(fetchMock.mock.calls[1][1].headers).toEqual({ Authorization: "Bearer nvapi-test" });
  });

  it.each([
    ["https://user:pa55@gw.example:8443/k9f3a7c1d5e8/v1/messages?token=q7w8#frag", "https://gw.example:8443"],
    ["gw.example/k9f3a7c1d5e8/v1/messages", "unparseable-url"],
  ])("names only the scheme, host and port of %s when it replays on a fresh socket", async (url, named) => {
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }))
      .mockResolvedValueOnce({ status: 200, ok: true });
    vi.doMock("undici", async () => {
      const actual = await vi.importActual("undici");
      return { ...actual, fetch: fetchMock };
    });
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    onTestFinished(() => log.mockRestore());

    const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");
    const res = await proxyAwareFetch(url, { method: "POST", body: "{}" });

    expect(res.status).toBe(200);
    expect(fetchMock.mock.calls.map(([sentTo]) => sentTo)).toEqual([url, url]);
    expect(log.mock.calls.map(([line]) => line.split("[DBG:FETCH] ")[1])).toEqual([
      `stale keep-alive socket (UND_ERR_SOCKET), retrying on fresh socket: ${named}`,
    ]);
  });

  it("does not replay on the fresh socket when the caller aborted or the body is a locked stream", async () => {
    const fetchMock = vi.fn()
      .mockRejectedValue(Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }));
    vi.doMock("undici", async () => {
      const actual = await vi.importActual("undici");
      return { ...actual, fetch: fetchMock };
    });

    const { proxyAwareFetch, resetDirectDispatchersForTests } = await import("../../open-sse/utils/proxyFetch.js");
    resetDirectDispatchersForTests();

    const controller = new AbortController();
    controller.abort();
    await expect(
      proxyAwareFetch("https://integrate.api.nvidia.com/v1/chat/completions", {
        method: "POST",
        body: "{}",
        signal: controller.signal,
      })
    ).rejects.toThrow(/fetch failed/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not replay on an ambiguous bare fetch failed (request may have been served)", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new TypeError("fetch failed"));
    vi.doMock("undici", async () => {
      const actual = await vi.importActual("undici");
      return { ...actual, fetch: fetchMock };
    });

    const { proxyAwareFetch, resetDirectDispatchersForTests } = await import("../../open-sse/utils/proxyFetch.js");
    resetDirectDispatchersForTests();

    await expect(
      proxyAwareFetch("https://integrate.api.nvidia.com/v1/chat/completions", {
        method: "POST",
        body: "{}",
      })
    ).rejects.toThrow(/fetch failed/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("does not replay when FETCH_FRESH_RETRY=off", async () => {
    process.env.FETCH_FRESH_RETRY = "off";
    const fetchMock = vi.fn()
      .mockRejectedValue(Object.assign(new Error("fetch failed"), { cause: { code: "UND_ERR_SOCKET" } }));
    vi.doMock("undici", async () => {
      const actual = await vi.importActual("undici");
      return { ...actual, fetch: fetchMock };
    });

    const { proxyAwareFetch, resetDirectDispatchersForTests } = await import("../../open-sse/utils/proxyFetch.js");
    resetDirectDispatchersForTests();

    await expect(
      proxyAwareFetch("https://integrate.api.nvidia.com/v1/chat/completions", {
        method: "POST",
        body: "{}",
      })
    ).rejects.toThrow(/fetch failed/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("uses the fresh-socket dispatcher immediately when forceFreshSocket is requested", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce({ status: 200, ok: true });
    vi.doMock("undici", async () => {
      const actual = await vi.importActual("undici");
      return { ...actual, fetch: fetchMock };
    });

    const { proxyAwareFetch, getDirectDispatcher, resetDirectDispatchersForTests } = await import("../../open-sse/utils/proxyFetch.js");
    resetDirectDispatchersForTests();

    await proxyAwareFetch(
      "https://integrate.api.nvidia.com/v1/chat/completions",
      { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" },
      { forceFreshSocket: true }
    );

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][1].dispatcher).toBeInstanceOf((await import("undici")).Agent);
    expect(fetchMock.mock.calls[0][1].dispatcher).not.toBe(await getDirectDispatcher(false));
  });

  it("reuses a proxy tunnel but bypasses it for a fresh request", async () => {
    const { createServer } = await import("node:http");
    const { once } = await import("node:events");
    const { setImmediate } = await import("node:timers/promises");
    const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");
    const tunnels = new Map();
    const origin = createServer((request, response) => {
      response.end(String(tunnels.get(request.socket)));
    });
    const proxy = createServer();
    proxy.on("connect", (_, socket) => {
      tunnels.set(socket, tunnels.size + 1);
      socket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
      origin.emit("connection", socket);
    });
    proxy.listen(0, "127.0.0.1");
    await once(proxy, "listening");
    const url = `http://127.0.0.1:${proxy.address().port}`;
    const send = async (forceFreshSocket = false) => {
      const response = await proxyAwareFetch("http://origin.invalid/test", {}, { enabled: true, url, strictProxy: true, forceFreshSocket });
      const tunnel = await response.text();
      await setImmediate();
      return tunnel;
    };
    try {
      expect(await send()).toBe("1");
      expect(await send()).toBe("1");
      expect(await send(true)).toBe("2");
      expect(await send()).toBe("1");
    } finally {
      for (const socket of tunnels.keys()) socket.destroy();
      await new Promise(resolve => proxy.close(resolve));
    }
  });

  it("replays once on a fresh tunnel when a proxied request dies on a stale socket", async () => {
    const stale = Object.assign(new TypeError("fetch failed"), { cause: Object.assign(new Error("other side closed"), { code: "UND_ERR_SOCKET" }) });
    const fetchMock = vi.fn()
      .mockRejectedValueOnce(stale)
      .mockResolvedValueOnce(new Response("{}", { status: 200 }));
    vi.doMock("undici", async () => {
      const actual = await vi.importActual("undici");
      class ProxyAgent extends actual.Agent {}
      return { ...actual, ProxyAgent, fetch: fetchMock };
    });

    const { proxyAwareFetch, resetDirectDispatchersForTests } = await import("../../open-sse/utils/proxyFetch.js");
    resetDirectDispatchersForTests();

    const res = await proxyAwareFetch(
      "https://api.anthropic.com/v1/messages",
      { method: "POST", body: "{}" },
      { enabled: true, url: "http://127.0.0.1:8888", strictProxy: true }
    );

    expect(res.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[1][1].dispatcher).not.toBe(fetchMock.mock.calls[0][1].dispatcher);
  });

  it("BaseExecutor.execute sets forceFreshSocket=true when retrying after connect timeout or 502", async () => {
    const fetchMock = vi.fn();
    vi.doMock("../../open-sse/utils/proxyFetch.js", () => ({ proxyAwareFetch: (...args) => fetchMock(...args) }));

    const { BaseExecutor } = await import("../../open-sse/executors/base.js");
    const ex = new BaseExecutor("nvidia", {
      baseUrl: "https://integrate.api.nvidia.com/v1/chat/completions",
      timeoutMs: 15,
      retry: { 502: { attempts: 2, delayMs: 0 } },
    });

    fetchMock
      .mockImplementationOnce((_url, opts) => new Promise((_resolve, reject) => {
        opts.signal.addEventListener("abort", () => {
          const err = new Error("fetch connect timeout");
          err.name = "AbortError";
          reject(err);
        });
      }))
      .mockResolvedValueOnce({ status: 200, headers: { get: () => "application/json" } });

    const out = await ex.execute({
      model: "deepseek-ai/deepseek-v4-flash",
      body: { messages: [] },
      stream: true,
      credentials: { apiKey: "nvapi-key" },
    });

    expect(out.response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(fetchMock.mock.calls[0][2]).toBeNull();
    expect(fetchMock.mock.calls[1][2]).toEqual({ forceFreshSocket: true });
  });

  it("DefaultExecutor.transformRequest strips stream_options on non-streaming calls without mutating input body", async () => {
    const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
    const ex = new DefaultExecutor("nvidia");
    const input = {
      model: "deepseek-ai/deepseek-v4-flash",
      messages: [{ role: "user", content: "hi" }],
      stream_options: { include_usage: true },
    };

    const nonStreamBody = ex.transformRequest("deepseek-ai/deepseek-v4-flash", input, false, { apiKey: "nvapi-x" });
    expect(nonStreamBody.stream_options).toBeUndefined();
    expect(input.stream_options).toEqual({ include_usage: true });

    const omittedStreamArgBody = ex.transformRequest("deepseek-ai/deepseek-v4-flash", input);
    expect(omittedStreamArgBody.stream_options).toBeUndefined();

    const streamBody = ex.transformRequest("deepseek-ai/deepseek-v4-flash", input, true, { apiKey: "nvapi-x" });
    expect(streamBody.stream_options).toEqual({ include_usage: true });
  });
});
