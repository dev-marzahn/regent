import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const fetchMock = vi.fn();
vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  proxyAwareFetch: (...args) => fetchMock(...args),
}));

const { BaseExecutor } = await import("../../open-sse/executors/base.js");

function statusResponse(status) {
  return { status, headers: { get: () => "" } };
}

class HookedExecutor extends BaseExecutor {
  constructor(config, onRetryDelay) {
    super("test", config);
    this.onRetryDelay = onRetryDelay;
  }

  async computeRetryDelay(response, attempt, baseDelay) {
    return this.onRetryDelay(response, attempt, baseDelay);
  }
}

const creds = { apiKey: "k" };

beforeEach(() => fetchMock.mockReset());

describe("BaseExecutor.execute retry and fallback", () => {
  it("retries configured 502 attempts until a request succeeds", async () => {
    const ex = new BaseExecutor("test", {
      baseUrl: "https://x/api",
      retry: { 502: { attempts: 3, delayMs: 0 } },
    });
    fetchMock
      .mockResolvedValueOnce(statusResponse(502))
      .mockResolvedValueOnce(statusResponse(502))
      .mockResolvedValueOnce(statusResponse(200));

    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("returns the final 502 response after exhausting configured attempts", async () => {
    const ex = new BaseExecutor("test", {
      baseUrl: "https://x/api",
      retry: { 502: { attempts: 2, delayMs: 0 } },
    });
    fetchMock.mockResolvedValue(statusResponse(502));

    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(502);
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("falls over to the next baseUrl on 429", async () => {
    const ex = new BaseExecutor("test", {
      baseUrls: ["https://a/api", "https://b/api"],
      retry: { 429: { attempts: 0 } },
    });
    fetchMock.mockResolvedValueOnce(statusResponse(429)).mockResolvedValueOnce(statusResponse(200));

    const out = await ex.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(out.response.status).toBe(200);
    expect(out.url).toBe("https://b/api");
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("maps network errors to the 502 retry config and rethrows when attempts are exhausted", async () => {
    const retried = new BaseExecutor("test", {
      baseUrl: "https://x/api",
      retry: { 502: { attempts: 1, delayMs: 0 } },
    });
    fetchMock
      .mockImplementationOnce(async () => {
        throw new Error("ECONNRESET");
      })
      .mockResolvedValueOnce(statusResponse(200));

    const ok = await retried.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(ok.response.status).toBe(200);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    fetchMock.mockReset();
    const unretried = new BaseExecutor("test", {
      baseUrl: "https://x/api",
      retry: { 502: { attempts: 0 } },
    });
    fetchMock.mockImplementationOnce(async () => {
      throw new Error("boom");
    });

    await expect(
      unretried.execute({ model: "m", body: {}, stream: false, credentials: creds }),
    ).rejects.toThrow("boom");
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("invokes computeRetryDelay only for configured statuses and honours false as a veto", async () => {
    const calls = [];
    const ex500 = new HookedExecutor(
      { baseUrl: "https://x/api", retry: { 503: { attempts: 1, delayMs: 0 } } },
      (r) => {
        calls.push(r.status);
        return 0;
      },
    );
    fetchMock.mockResolvedValueOnce(statusResponse(500));
    const res500 = await ex500.execute({ model: "m", body: {}, stream: false, credentials: creds });
    expect(res500.response.status).toBe(500);
    expect(calls).toEqual([]);

    const exVeto = new HookedExecutor(
      { baseUrl: "https://x/api", retry: { 429: { attempts: 5, delayMs: 0 } } },
      () => false,
    );
    fetchMock.mockResolvedValueOnce(statusResponse(429));
    const res429 = await exVeto.execute({
      model: "m",
      body: {},
      stream: false,
      credentials: creds,
    });
    expect(res429.response.status).toBe(429);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
