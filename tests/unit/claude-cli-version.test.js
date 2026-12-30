import http from "node:http";
import { afterAll, beforeAll, describe, expect, it, vi } from "vite-plus/test";

const ENV_KEYS = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
  "CLAUDE_CLI_VERSION",
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
for (const k of ENV_KEYS) delete process.env[k];

const { CLAUDE_CLI_VERSION } = await import("../../open-sse/providers/shared.js");
const { proxyAwareFetch } = await import("../../open-sse/utils/proxyFetch.js");

let proxyServer, proxyUrl;
const tunnelTargets = [];

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

beforeAll(async () => {
  proxyServer = http.createServer((_req, res) => {
    res.statusCode = 403;
    res.end();
  });
  proxyServer.on("connect", (req, socket) => {
    tunnelTargets.push(req.url);
    socket.end("HTTP/1.1 403 Forbidden\r\n\r\n");
  });
  await listen(proxyServer);
  proxyUrl = `http://127.0.0.1:${proxyServer.address().port}`;
});

afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await new Promise((resolve) => proxyServer.close(resolve));
});

describe("a request that names a Claude Code version", () => {
  it("sends the npm lookup through the request's connection proxy", async () => {
    await expect(
      proxyAwareFetch(
        "http://127.0.0.1:9/v1/messages",
        {
          method: "POST",
          headers: { "User-Agent": "claude-cli/1.0.0 (external, cli)" },
          body: "{}",
        },
        { enabled: true, url: proxyUrl, strictProxy: true },
      ),
    ).rejects.toThrow();

    await vi.waitFor(() => expect(tunnelTargets).toContain("registry.npmjs.org:443"), {
      timeout: 4000,
    });
  });

  it("sends any provider's request without waiting for npm, and the next one with its answer", async () => {
    vi.resetModules();
    const fresh = await import("../../open-sse/utils/proxyFetch.js");
    const lookup = Promise.withResolvers();
    const relay = http.createServer((req, res) => {
      if (req.headers["x-relay-target"] === "https://registry.npmjs.org") lookup.resolve(res);
      else res.end(req.headers["user-agent"]);
    });
    await listen(relay);
    const vercelRelayUrl = `http://127.0.0.1:${relay.address().port}`;
    const userAgentSent = async () => {
      const headers = { "User-Agent": "claude-cli/1.0.0 (external, sdk-cli)" };
      const url = "https://provider.example/v1/messages";
      return (await fresh.proxyAwareFetch(url, { headers }, { vercelRelayUrl })).text();
    };

    expect(await userAgentSent()).toBe(`claude-cli/${CLAUDE_CLI_VERSION} (external, sdk-cli)`);

    (await lookup.promise).end(JSON.stringify({ version: "999.0.0" }));
    await vi.waitFor(async () =>
      expect(await userAgentSent()).toBe("claude-cli/999.0.0 (external, sdk-cli)"),
    );
    await new Promise((resolve) => relay.close(resolve));
  });
});
