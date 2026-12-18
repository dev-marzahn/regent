import { EventEmitter } from "node:events";
import http2 from "node:http2";
import { afterEach, expect, it, vi } from "vite-plus/test";
import { resolveCursorModels } from "../../open-sse/services/cursorModels.js";
import { connectTlsThroughHttpProxy } from "../../open-sse/utils/httpProxyTunnel.js";

vi.mock("../../open-sse/utils/httpProxyTunnel.js", () => ({ connectTlsThroughHttpProxy: vi.fn() }));

afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it.each(["connect failure", "abort", "timeout"])(
  "releases the catalog tunnel on %s",
  async (failure) => {
    vi.useFakeTimers();
    const tunnel = new EventEmitter();
    tunnel.destroy = vi.fn();
    connectTlsThroughHttpProxy.mockResolvedValueOnce(tunnel);
    const controller = new AbortController();
    const request = new EventEmitter();
    request.end = () => {
      if (failure === "abort") controller.abort();
    };
    vi.spyOn(http2, "connect").mockImplementation(() => {
      if (failure === "connect failure") throw new Error("Unavailable");
      return Object.assign(new EventEmitter(), {
        request: () => request,
        close: vi.fn(),
        destroy: vi.fn(),
      });
    });
    const result = resolveCursorModels(
      { accessToken: "demo", providerSpecificData: { machineId: "demo" } },
      { signal: controller.signal, proxyUrl: "http://proxy.example" },
    );
    await vi.runAllTimersAsync();
    expect(await result).toBeNull();
    expect(tunnel.destroy).toHaveBeenCalledOnce();
  },
);
