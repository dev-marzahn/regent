import { describe, it, expect, vi } from "vite-plus/test";

const { tlsFetchMock } = vi.hoisted(() => ({ tlsFetchMock: vi.fn() }));
vi.mock("../../open-sse/services/opencodeTlsClient.js", () => ({
  opencodeTlsFetch: tlsFetchMock,
  OpencodeTlsUnavailableError: class extends Error {},
}));
vi.mock("../../open-sse/utils/opencodeCliRunner.js", () => ({
  findOpencodeBinary: () => null,
  formatOpencodeCliPrompt: () => "",
  executeOpencodeCli: vi.fn(),
}));

describe("OpenCodeExecutor proxy forwarding", () => {
  it("forwards the resolved connection proxy URL to opencodeTlsFetch and returns the response", async () => {
    tlsFetchMock.mockResolvedValueOnce(new Response("ok", { status: 200 }));

    const { OpenCodeExecutor } = await import("../../open-sse/executors/opencode.js");
    const exec = new OpenCodeExecutor("opencode", { baseUrl: "https://opencode.ai" });
    const result = await exec.execute({
      model: "oc/gpt-oss-120b",
      body: { messages: [{ role: "user", content: "hi" }] },
      stream: true,
      credentials: {},
      proxyOptions: { connectionProxyEnabled: true, connectionProxyUrl: "socks5://127.0.0.1:9050" },
    });

    expect(result.response.status).toBe(200);
    expect(tlsFetchMock).toHaveBeenCalledTimes(1);
    expect(tlsFetchMock.mock.calls[0][2].proxyUrl).toBe("socks5://127.0.0.1:9050");
  });
});
