import http from "node:http";
import http2 from "node:http2";
import { afterAll, afterEach, beforeAll, beforeEach, describe, it, expect, vi } from "vite-plus/test";

import { CursorExecutor } from "../../open-sse/executors/cursor.js";
import { clearCursorModelCache } from "../../open-sse/services/cursorModels.js";
import { PROVIDER_OAUTH } from "../../open-sse/config/providers.js";

const CURSOR_AGENT_HOST = new URL(PROVIDER_OAUTH.cursor.agentEndpoint).hostname;

const credentials = {
  accessToken: "test-token",
  providerSpecificData: { machineId: "a".repeat(64) },
};

function stubSession(executor) {
  const connect = vi.fn(() => ({
    responseHeaders: Promise.resolve({ ":status": 200 }),
    write() {},
    end() {},
    close() {},
    async read() { return { value: undefined, done: true }; },
  }));
  executor.openAgentHttp2Stream = connect;
  return connect;
}

function runAgent(executor, proxyOptions, model = "gpt-5.2") {
  return executor.executeAgent({
    model,
    body: { messages: [{ role: "user", content: "hi" }] },
    stream: false,
    credentials,
    proxyOptions,
  });
}

describe("Cursor AgentService strict-proxy policy guard", () => {
  it("opens the h2 session through connectionProxyUrl with its credentials when that pool is strict", async () => {
    const executor = new CursorExecutor();
    const connect = stubSession(executor);
    await expect(runAgent(executor, {
      strictProxy: true,
      connectionProxyEnabled: true,
      connectionProxyUrl: "http://user:secret@10.0.128.91:8891",
    })).resolves.toBeTruthy();
    expect(connect).toHaveBeenCalledTimes(1);
    expect(connect.mock.calls[0][3]).toBe("http://user:secret@10.0.128.91:8891");
  });

  it("fails closed when noProxy excludes the agent host", async () => {
    const executor = new CursorExecutor();
    const connect = stubSession(executor);
    await expect(runAgent(executor, {
      strictProxy: true,
      connectionProxyEnabled: true,
      connectionProxyUrl: "http://127.0.0.1:9",
      connectionNoProxy: "*",
    })).rejects.toThrow(/strict proxy/u);
    expect(connect).not.toHaveBeenCalled();
  });
});

describe("Cursor auto model lookup under a strict proxy", () => {
  const tunnelTargets = [];
  let proxy;
  let proxyUrl;

  beforeAll(async () => {
    proxy = http.createServer((_req, res) => res.writeHead(405).end());
    proxy.on("connect", (req, socket) => {
      tunnelTargets.push(req.url);
      socket.end("HTTP/1.1 502 Bad Gateway\r\n\r\n");
    });
    await new Promise((resolve) => proxy.listen(0, "127.0.0.1", resolve));
    proxyUrl = `http://127.0.0.1:${proxy.address().port}`;
  });

  afterAll(async () => {
    await new Promise((resolve) => proxy.close(resolve));
  });

  beforeEach(() => {
    tunnelTargets.length = 0;
    clearCursorModelCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it.each(["auto", "default"])("sends the %s catalog lookup through the proxy, never directly", async (model) => {
    const direct = vi.spyOn(http2, "connect").mockImplementation(() => {
      throw new Error("direct connection blocked by test");
    });
    const executor = new CursorExecutor();
    const connect = stubSession(executor);
    await runAgent(executor, {
      strictProxy: true,
      connectionProxyEnabled: true,
      connectionProxyUrl: proxyUrl,
    }, model);
    expect(direct).not.toHaveBeenCalled();
    expect(tunnelTargets).toEqual([`${CURSOR_AGENT_HOST}:443`]);
    expect(connect.mock.calls[0][3]).toBe(proxyUrl);
  });

  it("keeps the catalog lookup direct when the proxy is not strict", async () => {
    const direct = vi.spyOn(http2, "connect").mockImplementation(() => {
      throw new Error("direct connection blocked by test");
    });
    const executor = new CursorExecutor();
    stubSession(executor);
    await runAgent(executor, {
      strictProxy: false,
      connectionProxyEnabled: true,
      connectionProxyUrl: proxyUrl,
    }, "auto");
    expect(direct).toHaveBeenCalledTimes(1);
    expect(tunnelTargets).toEqual([]);
  });
});
