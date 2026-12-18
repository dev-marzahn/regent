import { afterEach, describe, expect, it, vi } from "vite-plus/test";

const loopback = "http://localhost:8888/search";

async function search(endpoint, providerOptions, configOverrides) {
  vi.stubEnv("SEARXNG_URL", endpoint);
  vi.resetModules();
  const { default: provider } = await import("../../open-sse/providers/registry/searxng.js");
  const { handleSearchCore } = await import("../../open-sse/handlers/search/index.js");
  return handleSearchCore({
    body: { query: "latest release", provider_options: providerOptions },
    provider,
    providerConfig: { ...provider.searchConfig, ...configOverrides },
    credentials: null,
  });
}

function jsonResults() {
  return Response.json({
    results: [{ title: "Article", url: "https://example.com/a", content: "Preview" }],
  });
}

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("SearXNG on an internal endpoint", () => {
  it.each([loopback, "http://192.168.1.5:8080/search"])("reaches the configured endpoint %s", async (endpoint) => {
    const fetchMock = vi.fn(jsonResults);
    vi.stubGlobal("fetch", fetchMock);

    const result = await search(endpoint);

    expect(result.success, result.error).toBe(true);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = new URL(fetchMock.mock.calls[0][0]);
    expect(url.origin + url.pathname).toBe(endpoint);
    expect(url.searchParams.get("q")).toBe("latest release");
    expect(result.data.results[0].url).toBe("https://example.com/a");
  });

  it.each([undefined, "   "])("blocks the default when SEARXNG_URL is %j", async (endpoint) => {
    const fetchMock = vi.fn(jsonResults);
    vi.stubGlobal("fetch", fetchMock);

    const result = await search(endpoint);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Blocked URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("respects disabled registry trust even when the environment names the endpoint", async () => {
    const fetchMock = vi.fn(jsonResults);
    vi.stubGlobal("fetch", fetchMock);

    const result = await search(loopback, undefined, { trustBaseUrl: false });

    expect(result.error).toMatch(/Blocked URL/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still blocks a caller-supplied internal baseUrl", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const result = await search(loopback, { baseUrl: "http://169.254.169.254/latest" });

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/provider_options\.baseUrl is not allowed/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("still blocks a redirect from the trusted endpoint to another internal host", async () => {
    const fetchMock = vi.fn(jsonResults).mockReturnValueOnce(Response.redirect("http://127.0.0.1:22/"));
    vi.stubGlobal("fetch", fetchMock);

    const result = await search(loopback);

    expect(result.success).toBe(false);
    expect(result.error).toMatch(/Blocked URL/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
