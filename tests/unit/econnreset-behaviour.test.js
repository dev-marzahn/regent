import http from "node:http";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";
import { BaseExecutor } from "../../open-sse/executors/base.js";
import { formatProviderError } from "../../open-sse/utils/error.js";
import { proxyAwareFetch } from "../../open-sse/utils/proxyFetch.js";
import { PROXY_UNAVAILABLE } from "../../open-sse/utils/proxyScope.js";

const ENV_KEYS = [
  "HTTP_PROXY",
  "http_proxy",
  "HTTPS_PROXY",
  "https_proxy",
  "ALL_PROXY",
  "all_proxy",
  "NO_PROXY",
  "no_proxy",
];
const savedEnv = Object.fromEntries(ENV_KEYS.map((k) => [k, process.env[k]]));
for (const k of ENV_KEYS) delete process.env[k];
process.env.NO_PROXY = "*";

function listen(server) {
  return new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
}

function close(server) {
  return new Promise((resolve) => server.close(resolve));
}

const BODY = {
  model: "claude-sonnet-5-5",
  stream: false,
  messages: [{ role: "user", content: "hi" }],
};

let rstServer, rstUrl, rstHits;
let midServer, midUrl, midHits;
let okServer, okUrl;
let proxyServer, proxyUrl, proxyHits;

beforeAll(async () => {
  rstServer = http.createServer((req, res) => {
    rstHits++;
    req.on("end", () => res.socket.resetAndDestroy());
    req.resume();
  });
  await listen(rstServer);
  rstUrl = `http://127.0.0.1:${rstServer.address().port}/v1/messages`;

  midServer = http.createServer((req, res) => {
    midHits++;
    req.on("end", () => {
      res.writeHead(200, { "content-type": "text/event-stream" });
      res.write('data: {"type":"message_start"}\n\n', () => {
        res.socket.resetAndDestroy();
      });
    });
    req.resume();
  });
  await listen(midServer);
  midUrl = `http://127.0.0.1:${midServer.address().port}/v1/messages`;

  okServer = http.createServer((req, res) => {
    req.resume();
    req.on("end", () => res.end(JSON.stringify({ ok: true })));
  });
  await listen(okServer);
  okUrl = `http://127.0.0.1:${okServer.address().port}/v1/messages`;

  proxyServer = http.createServer((req, res) => {
    proxyHits++;
    res.socket.resetAndDestroy();
  });
  proxyServer.on("connect", (_req, clientSocket) => {
    proxyHits++;
    clientSocket.write("HTTP/1.1 200 Connection Established\r\n\r\n");
    clientSocket.resetAndDestroy();
  });
  await listen(proxyServer);
  proxyUrl = `http://127.0.0.1:${proxyServer.address().port}`;
});

beforeEach(() => {
  rstHits = 0;
  midHits = 0;
  proxyHits = 0;
});

afterAll(async () => {
  for (const [k, v] of Object.entries(savedEnv)) {
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  await Promise.all([rstServer, midServer, okServer, proxyServer].map(close));
});

describe("ECONNRESET transport behaviour", () => {
  it("retries request-phase RST per 502 retry config and formats the production error string", async () => {
    const ex = new BaseExecutor("claude", {
      baseUrl: rstUrl,
      retry: { 502: { attempts: 3, delayMs: 0 } },
    });
    let caught;
    try {
      await ex.execute({
        model: BODY.model,
        body: BODY,
        stream: false,
        credentials: { accessToken: "tok" },
      });
    } catch (e) {
      caught = e;
    }

    expect(caught?.message).toBe("fetch failed");
    expect(caught?.cause?.code).toBe("ECONNRESET");
    expect(rstHits).toBe(5);
    expect(formatProviderError(caught, "claude", BODY.model, 502)).toBe(
      "[502]: fetch failed (cause: ECONNRESET: read ECONNRESET)",
    );
  });

  it("stops after the initial request-phase RST when retries are disabled", async () => {
    const ex = new BaseExecutor("claude", {
      baseUrl: rstUrl,
      retry: { 502: { attempts: 0, delayMs: 0 } },
    });
    await expect(
      ex.execute({
        model: BODY.model,
        body: BODY,
        stream: false,
        credentials: { accessToken: "tok" },
      }),
    ).rejects.toMatchObject({ message: "fetch failed" });
    expect(rstHits).toBe(2);
  });

  it("does not retry a read-phase RST after response headers are received", async () => {
    const ex = new BaseExecutor("claude", {
      baseUrl: midUrl,
      retry: { 502: { attempts: 3, delayMs: 0 } },
    });
    const result = await ex.execute({
      model: BODY.model,
      body: BODY,
      stream: true,
      credentials: { accessToken: "tok" },
    });

    expect(result.response.status).toBe(200);
    await expect(result.response.text()).rejects.toThrow(/terminated|ECONNRESET|aborted/i);
    expect(midHits).toBe(1);
  });

  it("falls back to direct on a dead proxy unless strictProxy is pinned", async () => {
    const res = await proxyAwareFetch(
      okUrl,
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(BODY),
      },
      { enabled: true, url: proxyUrl },
    );
    expect(res.status).toBe(200);
    expect(proxyHits).toBeGreaterThan(0);

    await expect(
      proxyAwareFetch(
        okUrl,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(BODY),
        },
        { enabled: true, url: proxyUrl, strictProxy: true },
      ),
    ).rejects.toMatchObject({
      code: PROXY_UNAVAILABLE,
      message: expect.stringMatching(/^Upstream proxy unavailable/),
    });
  });
});
