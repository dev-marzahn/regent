import * as fc from "fast-check";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const { executor } = vi.hoisted(() => ({
  executor: {
    noAuth: false,
    refreshCredentials: vi.fn(async () => null),
  },
}));

vi.mock("../../open-sse/executors/index.js", () => ({
  getExecutor: vi.fn(() => executor),
  hasSpecializedExecutor: vi.fn(() => false),
}));

vi.mock("../../open-sse/services/tokenRefresh.js", () => ({
  refreshWithRetry: vi.fn(async (fn) => fn()),
}));

vi.mock("../../open-sse/utils/proxyFetch.js", () => ({
  default: vi.fn(),
}));

import { handleEmbeddingsCore } from "../../open-sse/handlers/embeddingsCore.js";

function makeProviderResponse(body, status = 200) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

function makeProviderErrorResponse(status, message) {
  return new Response(JSON.stringify({ error: { message } }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

const VALID_EMBEDDING_RESPONSE = {
  object: "list",
  data: [
    {
      object: "embedding",
      index: 0,
      embedding: [0.1, 0.2, 0.3],
    },
  ],
  model: "text-embedding-ada-002",
  usage: { prompt_tokens: 3, total_tokens: 3 },
};

function makeOptions(overrides = {}) {
  return {
    body: { model: "text-embedding-ada-002", input: "Hello world" },
    modelInfo: { provider: "openai", model: "text-embedding-ada-002" },
    credentials: { apiKey: "sk-test-key" },
    log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() },
    onCredentialsRefreshed: vi.fn(),
    onRequestSuccess: vi.fn(),
    ...overrides,
  };
}

describe("handleEmbeddingsCore — request body, URL, and headers", () => {
  beforeEach(() => {
    executor.noAuth = false;
    executor.refreshCredentials.mockReset().mockResolvedValue(null);
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("constructs an OpenAI request body with default float encoding_format", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
    await handleEmbeddingsCore(
      makeOptions({ body: { model: "text-embedding-ada-002", input: "Hello world" } }),
    );
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1].body)).toEqual({
      model: "text-embedding-ada-002",
      input: "Hello world",
      encoding_format: "float",
    });
  });

  it("forwards array input and custom encoding_format on OpenAI requests", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
    await handleEmbeddingsCore(
      makeOptions({
        body: {
          model: "text-embedding-ada-002",
          input: ["Hello", "World"],
          encoding_format: "base64",
        },
      }),
    );
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1].body)).toMatchObject({
      input: ["Hello", "World"],
      encoding_format: "base64",
    });
  });

  it("forwards dimensions as outputDimensionality for single Gemini input", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      makeProviderResponse({ embedding: { values: [0.1, 0.2, 0.3] } }),
    );
    await handleEmbeddingsCore(
      makeOptions({
        body: { model: "gemini/gemini-embedding-2-preview", input: "test", dimensions: 1536 },
        modelInfo: { provider: "gemini", model: "gemini-embedding-2-preview" },
        credentials: { apiKey: "gemini-key" },
      }),
    );
    expect(JSON.parse(vi.mocked(fetch).mock.calls[0][1].body).outputDimensionality).toBe(1536);
  });

  it("forwards dimensions as outputDimensionality on each Gemini batch request", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(
      makeProviderResponse({
        embeddings: [{ values: [0.1, 0.2] }, { values: [0.3, 0.4] }],
      }),
    );
    await handleEmbeddingsCore(
      makeOptions({
        body: {
          model: "gemini/gemini-embedding-2-preview",
          input: ["hello", "world"],
          dimensions: 1536,
        },
        modelInfo: { provider: "gemini", model: "gemini-embedding-2-preview" },
        credentials: { apiKey: "gemini-key" },
      }),
    );
    const batchSent = JSON.parse(vi.mocked(fetch).mock.calls[0][1].body);
    expect(batchSent.requests).toHaveLength(2);
    expect(batchSent.requests[0].outputDimensionality).toBe(1536);
    expect(batchSent.requests[1].outputDimensionality).toBe(1536);
  });

  it.each([
    [
      "openai",
      "text-embedding-ada-002",
      { apiKey: "sk-test" },
      "https://api.openai.com/v1/embeddings",
    ],
    [
      "openrouter",
      "openai/text-embedding-ada-002",
      { apiKey: "sk-or-test" },
      "https://openrouter.ai/api/v1/embeddings",
    ],
    [
      "vercel-ai-gateway",
      "openai/text-embedding-3-small",
      { apiKey: "vag-key" },
      "https://ai-gateway.vercel.sh/v1/embeddings",
    ],
    [
      "openai-compatible-custom",
      "embed-v1",
      { apiKey: "sk-c", providerSpecificData: { baseUrl: "https://custom.ai/v1" } },
      "https://custom.ai/v1/embeddings",
    ],
    [
      "openai-compatible-myhost",
      "embed-v1",
      { apiKey: "sk-c", providerSpecificData: { baseUrl: "https://myhost.ai/v1/" } },
      "https://myhost.ai/v1/embeddings",
    ],
    [
      "openai-compatible-fallback",
      "embed",
      { apiKey: "sk-c", providerSpecificData: {} },
      "https://api.openai.com/v1/embeddings",
    ],
    ["ollama-local", "nomic-embed-text", {}, "http://localhost:11434/v1/embeddings"],
    [
      "ollama-local",
      "bge-m3",
      { providerSpecificData: { baseUrl: "http://192.168.1.100:11434///" } },
      "http://192.168.1.100:11434/v1/embeddings",
    ],
    [
      "ollama-local",
      "qwen3-embedding",
      { providerSpecificData: { baseUrl: "http://192.168.1.100:11434/v1" } },
      "http://192.168.1.100:11434/v1/embeddings",
    ],
    [
      "ollama-local",
      "qwen3-embedding",
      { providerSpecificData: { baseUrl: "http://192.168.1.100:11434/v1/embeddings" } },
      "http://192.168.1.100:11434/v1/embeddings",
    ],
    [
      "github",
      "text-embedding-3-small",
      { accessToken: "gho-oauth", copilotToken: "tid=copilot" },
      "https://api.githubcopilot.com/embeddings",
    ],
  ])("resolves embeddings URL for %s (%s)", async (provider, model, credentials, expectedUrl) => {
    vi.mocked(fetch).mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
    await handleEmbeddingsCore(makeOptions({ modelInfo: { provider, model }, credentials }));
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(expectedUrl);
  });

  it("rejects unsupported providers with 400 before calling fetch", async () => {
    for (const provider of ["gemini-cli", "antigravity"]) {
      const result = await handleEmbeddingsCore(
        makeOptions({ modelInfo: { provider, model: "embed" }, credentials: { apiKey: "tok" } }),
      );
      expect(result.success).toBe(false);
      expect(result.status).toBe(400);
      expect(result.error).toMatch(/does not support embeddings/i);
    }
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });

  it.each([
    [
      "OpenAI accessToken fallback",
      { provider: "openai", model: "text-embedding-ada-002" },
      { accessToken: "at-mytoken" },
      { Authorization: "Bearer at-mytoken", "Content-Type": "application/json" },
    ],
    [
      "OpenRouter attribution headers",
      { provider: "openrouter", model: "openai/text-embedding-ada-002" },
      { apiKey: "sk-or-key" },
      {
        Authorization: "Bearer sk-or-key",
        "HTTP-Referer": expect.any(String),
        "X-Title": expect.any(String),
      },
    ],
    [
      "GitHub Copilot token and IDE headers",
      { provider: "github", model: "text-embedding-3-small" },
      { accessToken: "gho-oauth", copilotToken: "tid=copilot" },
      { Authorization: "Bearer tid=copilot", "copilot-integration-id": "vscode-chat" },
    ],
    [
      "Ollama without apiKey",
      { provider: "ollama-local", model: "nomic-embed-text" },
      {},
      { Authorization: undefined },
    ],
    [
      "Ollama with apiKey",
      { provider: "ollama-local", model: "nomic-embed-text" },
      { apiKey: "ollama-secret" },
      { Authorization: "Bearer ollama-secret" },
    ],
  ])("sets provider headers for %s", async (_label, modelInfo, credentials, expectedHeaders) => {
    vi.mocked(fetch).mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
    await handleEmbeddingsCore(makeOptions({ modelInfo, credentials }));
    const { headers } = vi.mocked(fetch).mock.calls[0][1];
    for (const [key, value] of Object.entries(expectedHeaders)) {
      expect(headers[key]).toEqual(value);
    }
  });
});

describe("handleEmbeddingsCore — validation, responses, errors, and token refresh", () => {
  beforeEach(() => {
    executor.noAuth = false;
    executor.refreshCredentials.mockReset().mockResolvedValue(null);
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("rejects missing, empty-string, and non-string/non-array inputs with 400", async () => {
    const invalidInput = fc.oneof(
      fc.constant(undefined),
      fc.constant(null),
      fc.constant(""),
      fc.integer(),
      fc.boolean(),
      fc.record({ text: fc.string() }),
    );
    await fc.assert(
      fc.asyncProperty(invalidInput, async (input) => {
        const result = await handleEmbeddingsCore(
          makeOptions({ body: { model: "text-embedding-ada-002", input } }),
        );
        expect(result.success).toBe(false);
        expect(result.status).toBe(400);
      }),
      { numRuns: 20 },
    );
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();

    vi.mocked(fetch).mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
    const emptyArrayResult = await handleEmbeddingsCore(
      makeOptions({ body: { model: "text-embedding-ada-002", input: [] } }),
    );
    expect(emptyArrayResult.success).toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledOnce();
  });

  it("returns normalized JSON with CORS headers and invokes onRequestSuccess", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
    const onRequestSuccess = vi.fn();
    const result = await handleEmbeddingsCore(makeOptions({ onRequestSuccess }));

    expect(result.success).toBe(true);
    expect(result.response.status).toBe(200);
    expect(result.response.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(result.response.headers.get("Content-Type")).toContain("application/json");
    expect(onRequestSuccess).toHaveBeenCalledOnce();
    const body = await result.response.json();
    expect(body.object).toBe("list");
    expect(body.data[0]).toHaveProperty("embedding");

    const custom = { embeddings: [[0.1, 0.2]], model: "custom" };
    vi.mocked(fetch).mockResolvedValueOnce(makeProviderResponse(custom));
    const passthrough = await handleEmbeddingsCore(makeOptions());
    expect(await passthrough.response.json()).toEqual(custom);
  });

  it("propagates non-auth upstream HTTP errors without calling onRequestSuccess", async () => {
    const nonAuthErrorStatus = fc
      .integer({ min: 400, max: 599 })
      .filter((status) => status !== 401 && status !== 403);
    await fc.assert(
      fc.asyncProperty(nonAuthErrorStatus, async (status) => {
        vi.mocked(fetch).mockResolvedValueOnce(makeProviderErrorResponse(status, "upstream err"));
        const onRequestSuccess = vi.fn();
        const result = await handleEmbeddingsCore(makeOptions({ onRequestSuccess }));
        expect(result.success).toBe(false);
        expect(result.status).toBe(status);
        expect(onRequestSuccess).not.toHaveBeenCalled();
        const body = await result.response.json();
        expect(body).toHaveProperty("error.message");
      }),
      { numRuns: 15 },
    );
  });

  it("maps network errors and invalid JSON responses to 502", async () => {
    vi.mocked(fetch).mockRejectedValueOnce(new Error("ECONNREFUSED"));
    const netResult = await handleEmbeddingsCore(makeOptions());
    expect(netResult.success).toBe(false);
    expect(netResult.status).toBe(502);
    expect(netResult.error).toMatch(/ECONNREFUSED/);

    vi.mocked(fetch).mockResolvedValueOnce(
      new Response("not json }{", { status: 200, headers: { "Content-Type": "text/plain" } }),
    );
    const badJsonResult = await handleEmbeddingsCore(makeOptions());
    expect(badJsonResult.success).toBe(false);
    expect(badJsonResult.status).toBe(502);
  });

  it("refreshes credentials on 401, persists them, and retries with the new token", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(makeProviderErrorResponse(401, "unauthorized"))
      .mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
    executor.refreshCredentials.mockResolvedValueOnce({
      accessToken: "at-fresh",
      apiKey: "sk-fresh",
    });
    const onCredentialsRefreshed = vi.fn();
    const credentials = { apiKey: "sk-old", accessToken: "at-old", refreshToken: "rt-valid" };

    const result = await handleEmbeddingsCore(makeOptions({ credentials, onCredentialsRefreshed }));

    expect(result.success).toBe(true);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
    expect(vi.mocked(fetch).mock.calls[1][1].headers.Authorization).toBe("Bearer sk-fresh");
    expect(onCredentialsRefreshed).toHaveBeenCalledWith({
      accessToken: "at-fresh",
      apiKey: "sk-fresh",
    });
  });

  it("returns 401 without retrying when token refresh yields no new credentials", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(makeProviderErrorResponse(401, "unauthorized"));
    const result = await handleEmbeddingsCore(makeOptions({ credentials: { apiKey: "sk-bad" } }));

    expect(result.success).toBe(false);
    expect(result.status).toBe(401);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(1);
  });

  it("skips token refresh for noAuth providers", async () => {
    executor.noAuth = true;
    vi.mocked(fetch).mockResolvedValueOnce(makeProviderErrorResponse(401, "unauthorized"));
    const noAuthRes = await handleEmbeddingsCore(makeOptions());
    expect(noAuthRes.status).toBe(401);
    expect(executor.refreshCredentials).not.toHaveBeenCalled();
  });

  it("keeps the original auth error when retry fetch throws after refresh", async () => {
    vi.mocked(fetch)
      .mockResolvedValueOnce(makeProviderErrorResponse(403, "forbidden"))
      .mockRejectedValueOnce(new Error("socket hang up"));
    executor.refreshCredentials.mockResolvedValueOnce({ accessToken: "at-fresh" });
    const retryFailRes = await handleEmbeddingsCore(makeOptions());
    expect(retryFailRes.success).toBe(false);
    expect(retryFailRes.status).toBe(403);
  });

  it("returns 400 when adapter request construction rejects a misconfigured connection", async () => {
    const result = await handleEmbeddingsCore(
      makeOptions({
        modelInfo: { provider: "selfhosted-embedding", model: "bge-m3" },
        credentials: { apiKey: "sk-test", providerSpecificData: {} },
      }),
    );
    expect(result.success).toBe(false);
    expect(result.status).toBe(400);
    expect(vi.mocked(fetch)).not.toHaveBeenCalled();
  });
});

describe("handleEmbeddingsCore — declared input_type", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn());
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  const nvidiaOptions = (overrides = {}) =>
    makeOptions({
      body: { model: "nvidia/nvidia/nemotron-3.5-embed-8b", input: "Hello world" },
      modelInfo: { provider: "nvidia", model: "nvidia/nemotron-3.5-embed-8b" },
      credentials: { apiKey: "nvapi-test" },
      ...overrides,
    });

  const sentBody = () => JSON.parse(vi.mocked(fetch).mock.calls[0][1].body);

  it("defaults missing, empty, or invalid input_type to query and keeps valid client values", async () => {
    for (const inputType of [undefined, "", "bogus"]) {
      vi.mocked(fetch)
        .mockReset()
        .mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
      await handleEmbeddingsCore(
        nvidiaOptions({
          body: {
            model: "nvidia/nvidia/nemotron-3.5-embed-8b",
            input: "Hello world",
            ...(inputType !== undefined ? { input_type: inputType } : {}),
          },
        }),
      );
      expect(sentBody().input_type).toBe("query");
    }

    vi.mocked(fetch)
      .mockReset()
      .mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
    await handleEmbeddingsCore(
      nvidiaOptions({
        body: {
          model: "nvidia/nvidia/nemotron-3.5-embed-8b",
          input: "Hello world",
          input_type: "passage",
        },
      }),
    );
    expect(sentBody().input_type).toBe("passage");
  });

  it("omits input_type for models or providers that declare no params", async () => {
    vi.mocked(fetch).mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
    await handleEmbeddingsCore(
      nvidiaOptions({
        body: { model: "nvidia/nvidia/nvclip", input: "Hello world" },
        modelInfo: { provider: "nvidia", model: "nvidia/nvclip" },
      }),
    );
    expect("input_type" in sentBody()).toBe(false);

    vi.mocked(fetch)
      .mockReset()
      .mockResolvedValueOnce(makeProviderResponse(VALID_EMBEDDING_RESPONSE));
    await handleEmbeddingsCore(
      makeOptions({
        body: { model: "text-embedding-ada-002", input: "Hello world", input_type: "passage" },
      }),
    );
    expect("input_type" in sentBody()).toBe(false);
  });
});
