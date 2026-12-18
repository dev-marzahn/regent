import { describe, it, expect, vi, beforeEach } from "vite-plus/test";

const { createSessionMock, loadRuntimeDepMock } = vi.hoisted(() => ({
  createSessionMock: vi.fn(),
  loadRuntimeDepMock: vi.fn(),
}));

vi.mock("../../open-sse/services/lazyRuntime.js", () => ({
  loadRuntimeDep: loadRuntimeDepMock,
}));

const EXPECTED_CIPHER_LIST = [
  "TLS_AES_128_GCM_SHA256",
  "TLS_AES_256_GCM_SHA384",
  "TLS_CHACHA20_POLY1305_SHA256",
  "ECDHE-ECDSA-AES128-GCM-SHA256",
  "ECDHE-RSA-AES128-GCM-SHA256",
  "ECDHE-ECDSA-AES256-GCM-SHA384",
  "ECDHE-RSA-AES256-GCM-SHA384",
  "ECDHE-ECDSA-CHACHA20-POLY1305",
  "ECDHE-RSA-CHACHA20-POLY1305",
  "ECDHE-ECDSA-AES128-SHA",
  "ECDHE-RSA-AES128-SHA",
  "ECDHE-ECDSA-AES256-SHA",
  "ECDHE-RSA-AES256-SHA",
  "AES128-GCM-SHA256",
  "AES256-GCM-SHA384",
  "AES128-SHA",
  "AES256-SHA",
].join(":");

const flushMicrotasks = async () => {
  await Promise.resolve();
  await Promise.resolve();
};

describe("opencodeTlsClient", () => {
  let sessions;

  beforeEach(() => {
    vi.resetModules();
    sessions = [];
    createSessionMock.mockReset();
    loadRuntimeDepMock.mockReset();
    loadRuntimeDepMock.mockResolvedValue({ createSession: createSessionMock });
    createSessionMock.mockImplementation(async (options) => {
      const session = {
        options,
        close: vi.fn(),
        fetch: vi.fn(async () => new Response("ok", { status: 200 })),
      };
      sessions.push(session);
      return session;
    });
  });

  it("configures the BoringSSL cipher list, forwards method/body/signal, and omits proxy on direct calls", async () => {
    const response = new Response("data: ok\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
    const fetchMock = vi.fn().mockResolvedValue(response);
    createSessionMock.mockResolvedValue({ fetch: fetchMock, close: vi.fn() });

    const { opencodeTlsFetch } = await import("../../open-sse/services/opencodeTlsClient.js");
    const controller = new AbortController();
    const result = await opencodeTlsFetch(
      "https://opencode.ai/inference/v1/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
      { signal: controller.signal },
    );

    expect(createSessionMock).toHaveBeenCalledTimes(1);
    const options = createSessionMock.mock.calls[0][0];
    expect(options.emulation.tlsOptions.cipherList).toBe(EXPECTED_CIPHER_LIST);
    expect(options.proxy).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledWith(
      "https://opencode.ai/inference/v1/chat/completions",
      expect.objectContaining({ method: "POST", body: "{}", signal: controller.signal }),
    );
    expect(result.status).toBe(200);
    expect(result.headers.get("content-type")).toBe("text/event-stream");
    expect(result.headers.has("x-regent-proxy-via")).toBe(false);
  });

  it("reuses one session per proxy identity and isolates distinct proxies and credentials", async () => {
    const { opencodeTlsFetch } = await import("../../open-sse/services/opencodeTlsClient.js");
    await opencodeTlsFetch("https://opencode.ai/1", {});
    await opencodeTlsFetch("https://opencode.ai/2", {});
    expect(createSessionMock).toHaveBeenCalledTimes(1);
    expect(sessions[0].fetch).toHaveBeenCalledTimes(2);

    await opencodeTlsFetch("https://opencode.ai/3", {}, { proxyUrl: "socks5://127.0.0.1:9050" });
    await opencodeTlsFetch("https://opencode.ai/4", {}, { proxyUrl: "socks5://127.0.0.1:9050" });
    await opencodeTlsFetch("https://opencode.ai/5", {}, { proxyUrl: "http://alice:x@10.0.0.1:8080" });
    await opencodeTlsFetch("https://opencode.ai/6", {}, { proxyUrl: "http://bob:y@10.0.0.1:8080" });

    expect(createSessionMock).toHaveBeenCalledTimes(4);
    expect(createSessionMock.mock.calls[1][0].proxy).toBe("socks5://127.0.0.1:9050");
    expect(createSessionMock.mock.calls[1][0].emulation.tlsOptions.cipherList).toBe(EXPECTED_CIPHER_LIST);
    expect(createSessionMock.mock.calls[3][0].proxy).toBe("http://bob:y@10.0.0.1:8080");
    expect(sessions[1].fetch).toHaveBeenCalledTimes(2);
    expect(sessions[2].fetch).toHaveBeenCalledTimes(1);
    expect(sessions[3].fetch).toHaveBeenCalledTimes(1);
  });

  it("tags proxied responses with credential-free x-regent-proxy-via labels", async () => {
    const { opencodeTlsFetch } = await import("../../open-sse/services/opencodeTlsClient.js");
    const socks = await opencodeTlsFetch(
      "https://opencode.ai/a",
      {},
      { proxyUrl: "socks5://user:p%40ss@127.0.0.1:9050" },
    );
    expect(socks.headers.get("x-regent-proxy-via")).toBe("socks5://127.0.0.1:9050");

    const http = await opencodeTlsFetch(
      "https://opencode.ai/a",
      {},
      { proxyUrl: "http://u:p@10.0.0.1:8080" },
    );
    expect(http.headers.get("x-regent-proxy-via")).toBe("http://10.0.0.1:8080");

    const portless = await opencodeTlsFetch(
      "https://opencode.ai/a",
      {},
      { proxyUrl: "https://u:p@proxy.example.com" },
    );
    expect(portless.headers.get("x-regent-proxy-via")).toBe("https://proxy.example.com");

    const invalid = await opencodeTlsFetch("https://opencode.ai/a", {}, { proxyUrl: "not a url u:p@x" });
    expect(invalid.headers.get("x-regent-proxy-via")).toBe("unparseable-proxy-url");
  });

  it("evicts and closes the oldest proxy session once eight are cached", async () => {
    const { opencodeTlsFetch } = await import("../../open-sse/services/opencodeTlsClient.js");
    for (let i = 0; i < 8; i++) {
      await opencodeTlsFetch("https://opencode.ai/x", {}, { proxyUrl: `http://user:pw@proxy${i}.test:8080` });
    }
    expect(createSessionMock).toHaveBeenCalledTimes(8);
    expect(sessions[0].close).not.toHaveBeenCalled();

    await opencodeTlsFetch("https://opencode.ai/x", {}, { proxyUrl: "http://proxy8.test:8080" });
    await flushMicrotasks();

    expect(sessions[0].close).toHaveBeenCalledTimes(1);
    expect(sessions[1].close).not.toHaveBeenCalled();

    await opencodeTlsFetch("https://opencode.ai/x", {}, { proxyUrl: "http://user:pw@proxy0.test:8080" });
    expect(createSessionMock).toHaveBeenCalledTimes(10);
  });

  it("resetOpencodeTlsSession closes cached sessions and rebuilds on the next call", async () => {
    const { opencodeTlsFetch, resetOpencodeTlsSession } = await import(
      "../../open-sse/services/opencodeTlsClient.js"
    );
    await opencodeTlsFetch("https://opencode.ai/a", {});
    await opencodeTlsFetch("https://opencode.ai/a", {}, { proxyUrl: "socks5://p.test:1080" });
    expect(createSessionMock).toHaveBeenCalledTimes(2);

    resetOpencodeTlsSession();
    await flushMicrotasks();
    expect(sessions[0].close).toHaveBeenCalledTimes(1);
    expect(sessions[1].close).toHaveBeenCalledTimes(1);

    await opencodeTlsFetch("https://opencode.ai/a", {});
    expect(createSessionMock).toHaveBeenCalledTimes(3);
  });

  it("reports unavailable wreq-js builds and drops failed sessions so the next call retries", async () => {
    loadRuntimeDepMock
      .mockRejectedValueOnce(new Error("MODULE_NOT_FOUND"))
      .mockResolvedValueOnce({})
      .mockResolvedValue({ createSession: createSessionMock });
    createSessionMock
      .mockRejectedValueOnce(new Error("boom"))
      .mockResolvedValueOnce({
        close: vi.fn(),
        fetch: vi.fn(async () => new Response("ok", { status: 200 })),
      });

    const { opencodeTlsFetch, OpencodeTlsUnavailableError } = await import(
      "../../open-sse/services/opencodeTlsClient.js"
    );
    await expect(opencodeTlsFetch("https://opencode.ai/a", {})).rejects.toBeInstanceOf(
      OpencodeTlsUnavailableError,
    );
    const missingExportErr = await opencodeTlsFetch("https://opencode.ai/a", {}).catch((e) => e);
    expect(missingExportErr).toBeInstanceOf(OpencodeTlsUnavailableError);
    expect(missingExportErr.message).toContain("wreq-js runtime is missing createSession");

    await expect(
      opencodeTlsFetch("https://opencode.ai/a", {}, { proxyUrl: "http://127.0.0.1:7890" }),
    ).rejects.toBeInstanceOf(OpencodeTlsUnavailableError);

    const res = await opencodeTlsFetch("https://opencode.ai/a", {}, { proxyUrl: "http://127.0.0.1:7890" });
    expect(res.status).toBe(200);
    expect(createSessionMock).toHaveBeenCalledTimes(2);
  });

  it("redacts proxy credentials from Error rejections and rethrows non-Error rejections as-is", async () => {
    createSessionMock
      .mockResolvedValueOnce({
        close: vi.fn(),
        fetch: vi.fn().mockRejectedValue(new Error("connect failed via http://alice:s3cret@10.0.0.1:8080")),
      })
      .mockResolvedValueOnce({
        close: vi.fn(),
        fetch: vi.fn(async () => {
          throw "socket hang up";
        }),
      });
    const { opencodeTlsFetch } = await import("../../open-sse/services/opencodeTlsClient.js");

    const err = await opencodeTlsFetch(
      "https://opencode.ai/a",
      {},
      { proxyUrl: "http://alice:s3cret@10.0.0.1:8080" },
    ).catch((e) => e);
    expect(err.message).not.toContain("s3cret");
    expect(err.message).toContain("//***@10.0.0.1:8080");

    await expect(
      opencodeTlsFetch("https://opencode.ai/a", {}, { proxyUrl: "http://u:secret@p.test:1" }),
    ).rejects.toBe("socket hang up");
  });
});
