import { describe, it, expect, beforeEach, vi } from "vite-plus/test";
import {
  claudeTlsFetch,
  orderClaudeHeaders,
  isClaudeTlsCertError,
  isClaudeTlsReady,
  disableClaudeTlsRoute,
  isClaudeTlsRouteDisabled,
  __test__,
} from "../../open-sse/services/claudeTlsClient.js";

describe("claudeTlsClient", () => {
  beforeEach(() => {
    __test__.reset();
  });

  it("keeps TLS certificate verification on by default in wreq-js transport options", async () => {
    const createTransport = vi.fn(async () => ({ close: vi.fn() }));
    const fetch = vi.fn(async () => ({
      status: 200,
      statusText: "OK",
      headers: new Headers({ "content-type": "application/json" }),
      body: JSON.stringify({ ok: true }),
    }));
    __test__.setWreqModule({ createTransport, fetch });

    const res = await claudeTlsFetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: { "anthropic-version": "2023-06-01", authorization: "Bearer tok" },
      body: '{"hello":"world"}',
    });

    expect(res.status).toBe(200);
    expect(createTransport).toHaveBeenCalledTimes(1);
    const transportArg = createTransport.mock.calls[0][0];
    expect(transportArg.insecure).toBeUndefined();
    expect(transportArg.emulation.tlsOptions.insecure).toBeUndefined();
    expect(transportArg.emulation.tlsOptions.alpnProtocols).toEqual(["HTTP1"]);
  });

  it("orders and canonicalizes headers in Claude Code wire order", () => {
    const ordered = orderClaudeHeaders(
      {
        "x-custom": "1",
        "anthropic-version": "2023-06-01",
        authorization: "Bearer secret",
        accept: "application/json",
      },
      "https://api.anthropic.com/v1/messages",
      '{"a":1}',
    );
    const names = ordered.map(([name]) => name);
    expect(names.indexOf("Accept")).toBeLessThan(names.indexOf("Authorization"));
    expect(names.indexOf("Authorization")).toBeLessThan(names.indexOf("anthropic-version"));
    expect(names.indexOf("anthropic-version")).toBeLessThan(names.indexOf("Host"));
    expect(names.at(-1)).toBe("x-custom");
    expect(ordered.find(([n]) => n === "Host")?.[1]).toBe("api.anthropic.com");
    expect(ordered.find(([n]) => n === "Content-Length")?.[1]).toBe("7");
  });

  it("sets x-regent-proxy-via without credentials and redacts proxy userinfo in errors", async () => {
    const createTransport = vi.fn(async () => ({ close: vi.fn() }));
    const fetch = vi.fn(async () => ({
      status: 200,
      statusText: "OK",
      headers: new Headers(),
      body: "ok",
    }));
    __test__.setWreqModule({ createTransport, fetch });

    const res = await claudeTlsFetch(
      "https://api.anthropic.com/v1/messages",
      { method: "POST", headers: {} },
      "http://alice:supersecret@proxy.example:8080",
    );
    expect(res.headers.get("x-regent-proxy-via")).toBe("http://proxy.example:8080");
    expect(res.headers.get("x-9r-proxy-via")).toBeNull();

    fetch.mockRejectedValueOnce(new Error("connect failed via http://alice:supersecret@proxy.example:8080"));
    await expect(
      claudeTlsFetch(
        "https://api.anthropic.com/v1/messages",
        { method: "POST", headers: {} },
        "http://alice:supersecret@proxy.example:8080",
      ),
    ).rejects.toThrow(/proxy\.example:8080/);
    try {
      fetch.mockRejectedValueOnce(new Error("connect failed via http://alice:supersecret@proxy.example:8080"));
      await claudeTlsFetch(
        "https://api.anthropic.com/v1/messages",
        { method: "POST", headers: {} },
        "http://alice:supersecret@proxy.example:8080",
      );
    } catch (err) {
      expect(err.message).not.toContain("supersecret");
      expect(err.message).not.toContain("alice");
    }
  });

  it("identifies certificate verification errors and disables only the failing route", () => {
    __test__.setWreqModule({ createTransport: vi.fn(), fetch: vi.fn() });
    expect(isClaudeTlsReady()).toBe(true);
    expect(isClaudeTlsCertError(new Error("CERTIFICATE_VERIFY_FAILED"))).toBe(true);
    expect(isClaudeTlsCertError(new Error("self-signed certificate in chain"))).toBe(true);
    expect(isClaudeTlsCertError(new Error("ECONNRESET"))).toBe(false);

    disableClaudeTlsRoute("https://api.anthropic.com/v1/messages", "", "CERTIFICATE_VERIFY_FAILED");
    expect(isClaudeTlsRouteDisabled("https://api.anthropic.com/v1/messages", "")).toBe(true);
    expect(isClaudeTlsRouteDisabled("https://api.anthropic.com/v1/messages", "http://proxy.test:3128")).toBe(false);
    expect(isClaudeTlsRouteDisabled("https://other.test/v1/messages", "")).toBe(false);
    expect(isClaudeTlsReady()).toBe(true);
  });

  it("lets a disabled route recover once the cooldown has passed", () => {
    vi.useFakeTimers();
    try {
      __test__.setWreqModule({ createTransport: vi.fn(), fetch: vi.fn() });
      disableClaudeTlsRoute("https://api.anthropic.com/v1/messages", "", "CERTIFICATE_VERIFY_FAILED");
      expect(isClaudeTlsRouteDisabled("https://api.anthropic.com/v1/messages", "")).toBe(true);
      vi.advanceTimersByTime(60 * 60 * 1000);
      expect(isClaudeTlsRouteDisabled("https://api.anthropic.com/v1/messages", "")).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });
});
