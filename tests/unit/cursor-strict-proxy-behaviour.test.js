import * as fc from "fast-check";
import { describe, expect, it, vi } from "vite-plus/test";
import { CursorExecutor } from "../../open-sse/executors/cursor.js";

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
    async read() {
      return { value: undefined, done: true };
    },
  }));
  executor.openAgentHttp2Stream = connect;
  return connect;
}

function runAgent(executor, proxyOptions) {
  return executor.executeAgent({
    model: "gpt-5.2",
    body: { messages: [{ role: "user", content: "hi" }] },
    stream: false,
    credentials,
    proxyOptions,
  });
}

describe("Cursor AgentService strict-proxy policy guard", () => {
  it("fails closed without opening an h2 session when strict proxy intent is configured", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          {
            strictProxy: true,
            proxyPoolId: "pool-1",
            connectionProxyEnabled: true,
            connectionProxyUrl: "",
          },
          { strictProxy: true, proxyPoolId: "pool-1" },
          { strictProxy: true, enabled: true, url: "http://127.0.0.1:9" },
          {
            strictProxy: true,
            connectionProxyEnabled: true,
            connectionProxyUrl: "http://127.0.0.1:9",
          },
        ),
        async (proxyOptions) => {
          const executor = new CursorExecutor();
          const connect = stubSession(executor);
          await expect(runAgent(executor, proxyOptions)).rejects.toThrow(/strict proxy/u);
          expect(connect).not.toHaveBeenCalled();
        },
      ),
    );
  });

  it("allows direct h2 when proxy is non-strict, absent, has no proxy intent, or uses a relay", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(
          {
            strictProxy: false,
            proxyPoolId: "pool-1",
            connectionProxyEnabled: true,
            connectionProxyUrl: "http://127.0.0.1:9",
          },
          null,
          { strictProxy: true },
          { strictProxy: true, proxyPoolId: "relay-1", vercelRelayUrl: "https://relay.example/" },
        ),
        async (proxyOptions) => {
          const executor = new CursorExecutor();
          const connect = stubSession(executor);
          await expect(runAgent(executor, proxyOptions)).resolves.toBeTruthy();
          expect(connect).toHaveBeenCalledTimes(1);
        },
      ),
    );
  });

  it("wraps strict-proxy failures in a 5xx connection_error envelope via execute()", async () => {
    const executor = new CursorExecutor();
    stubSession(executor);
    const result = await executor.execute({
      model: "gpt-5.2",
      body: { messages: [{ role: "user", content: "hi" }] },
      stream: false,
      credentials,
      proxyOptions: { strictProxy: true, proxyPoolId: "pool-1" },
    });
    expect(result.response.status).toBeGreaterThanOrEqual(500);
    const payload = await result.response.json();
    expect(payload.error.message).toMatch(/strict proxy/u);
    expect(payload.error.type).toBe("connection_error");
  });
});
