import { describe, it, expect, vi, beforeEach, afterEach } from "vite-plus/test";

const MESSAGES_URL = "https://api.anthropic.com/v1/messages?beta=true";
const PROXY_URL = "http://127.0.0.1:1";
const OTHER_PROXY_URL = "http://127.0.0.1:2";
const COOLDOWN_PASSED_MS = 60 * 60 * 1000;

const upstream = vi.hoisted(() => ({ proxied: [], direct: [] }));

vi.mock("undici", async () => {
  const actual = await vi.importActual("undici");
  return {
    ...actual,
    fetch: async (url, options) => {
      (options.dispatcher?.constructor?.name === "ProxyAgent"
        ? upstream.proxied
        : upstream.direct
      ).push(String(url));
      throw Object.assign(new TypeError("fetch failed"), {
        cause: Object.assign(new Error("connect ECONNREFUSED"), { code: "ECONNREFUSED" }),
      });
    },
  };
});

vi.mock("../../open-sse/services/lazyRuntime.js", () => ({
  loadRuntimeDep: async () => {
    throw new Error("runtime dependencies are not loadable in this test");
  },
}));

async function loadExecutor({ wreqFetch }) {
  await import("undici");
  const { proxied, direct } = upstream;
  proxied.length = 0;
  direct.length = 0;
  const { __test__ } = await import("../../open-sse/services/claudeTlsClient.js");
  __test__.reset();
  __test__.setWreqModule({ createTransport: async () => ({ close() {} }), fetch: wreqFetch });
  const { DefaultExecutor } = await import("../../open-sse/executors/default.js");
  return { executor: new DefaultExecutor("claude"), proxied, direct };
}

const certFailure = () =>
  vi.fn(async () => {
    throw new Error("CERTIFICATE_VERIFY_FAILED");
  });

const strictProxy = (url) => ({ enabled: true, url, strictProxy: true });

const attempt = (executor, proxyOptions) =>
  executor
    .execute({
      model: "claude-sonnet-4-5",
      body: {
        model: "claude-sonnet-4-5",
        max_tokens: 8,
        messages: [{ role: "user", content: "hi" }],
      },
      stream: false,
      credentials: { apiKey: "sk-ant-api03-fixture" },
      proxyOptions,
    })
    .then(
      () => null,
      (error) => error,
    );

describe("Claude TLS certificate fallback keeps the connection's proxy rules", () => {
  beforeEach(() => {
    vi.resetModules();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("never leaves directly when a strict proxy fails after the certificate fallback", async () => {
    const wreqFetch = certFailure();
    const { executor, proxied, direct } = await loadExecutor({ wreqFetch });

    const error = await attempt(executor, strictProxy(PROXY_URL));

    expect(wreqFetch).toHaveBeenCalled();
    expect(error).toMatchObject({ code: "PROXY_UNAVAILABLE" });
    expect(proxied).toContain(MESSAGES_URL);
    expect(direct).toEqual([]);
  });

  it("recovers the impersonating transport for the same route after the cooldown", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    const wreqFetch = certFailure();
    const { executor } = await loadExecutor({ wreqFetch });

    await attempt(executor, strictProxy(PROXY_URL));
    const afterFirst = wreqFetch.mock.calls.length;
    await attempt(executor, strictProxy(PROXY_URL));
    expect(wreqFetch).toHaveBeenCalledTimes(afterFirst);

    vi.setSystemTime(Date.now() + COOLDOWN_PASSED_MS);
    await attempt(executor, strictProxy(PROXY_URL));
    expect(wreqFetch.mock.calls.length).toBeGreaterThan(afterFirst);
  });

  it("keeps the impersonating transport for a route that did not fail", async () => {
    const wreqFetch = certFailure();
    const { executor } = await loadExecutor({ wreqFetch });

    await attempt(executor, strictProxy(PROXY_URL));
    const afterFirstRoute = wreqFetch.mock.calls.length;
    await attempt(executor, strictProxy(OTHER_PROXY_URL));

    expect(wreqFetch.mock.calls.length).toBeGreaterThan(afterFirstRoute);
  });
});
