import { describe, it, expect, vi, beforeEach, afterEach } from "vite-plus/test";
import { settleUnderFakeClock } from "./helpers/fakeClock.js";

vi.mock("../../open-sse/translator/concerns/image.js", async (importOriginal) => ({
  ...(await importOriginal()),
  fetchImageAsBase64: vi.fn(),
}));

import { handleImageGenerationCore } from "../../open-sse/handlers/imageGenerationCore.js";
import { fetchImageAsBase64 } from "../../open-sse/translator/concerns/image.js";
import { CODEX_CLI_VERSION } from "../../open-sse/config/appConstants.js";

const originalFetch = global.fetch;
const jsonRes = (payload, status = 200) =>
  new Response(JSON.stringify(payload), {
    status,
    headers: { "Content-Type": "application/json" },
  });

describe("handleImageGenerationCore", () => {
  beforeEach(() => {
    global.fetch = vi.fn();
    fetchImageAsBase64.mockReset();
  });

  afterEach(() => {
    global.fetch = originalFetch;
    vi.useRealTimers();
  });

  it.each([
    [
      "missing prompt",
      { model: "openai/dall-e-3" },
      { provider: "openai", model: "dall-e-3" },
      "Missing required field: prompt",
    ],
    [
      "unsupported provider",
      { prompt: "test" },
      { provider: "unknown-provider", model: "test" },
      "does not support image generation",
    ],
  ])("returns 400 on %s", async (_label, body, modelInfo, expectedError) => {
    const result = await handleImageGenerationCore({
      body,
      modelInfo,
      credentials: { apiKey: "test-key" },
      log: null,
    });
    expect(result.success).toBe(false);
    expect(result.status).toBe(400);
    expect(result.error).toContain(expectedError);
  });

  it.each([
    [
      "openai",
      "dall-e-3",
      { prompt: "A cute cat", n: 1, size: "1024x1024" },
      { apiKey: "test-key" },
      () => jsonRes({ created: 1234567890, data: [{ url: "https://example.com/image.png" }] }),
      (url, init) => {
        expect(url).toBe("https://api.openai.com/v1/images/generations");
        expect(init).toMatchObject({
          method: "POST",
          headers: expect.objectContaining({
            "Content-Type": "application/json",
            Authorization: "Bearer test-key",
          }),
        });
        expect(init.body).toContain('"prompt":"A cute cat"');
      },
      (body) => expect(body.data[0].url).toBe("https://example.com/image.png"),
    ],
    [
      "gemini",
      "gemini-image-preview",
      { prompt: "A sunset" },
      { apiKey: "test-key" },
      () =>
        jsonRes({
          candidates: [
            {
              content: {
                parts: [{ text: "Generated image" }, { inlineData: { data: "base64imagedata" } }],
              },
            },
          ],
        }),
      (url, init) => {
        expect(url).toBe(
          "https://generativelanguage.googleapis.com/v1beta/models/gemini-image-preview:generateContent?key=test-key",
        );
        expect(init).toMatchObject({
          method: "POST",
          headers: expect.objectContaining({ "Content-Type": "application/json" }),
        });
        expect(JSON.parse(init.body)).toEqual({
          contents: [{ parts: [{ text: "A sunset" }] }],
          generationConfig: { responseModalities: ["TEXT", "IMAGE"] },
        });
      },
      (body) => expect(body.data[0].b64_json).toBe("base64imagedata"),
    ],
    [
      "minimax",
      "minimax-image-01",
      { prompt: "A mountain", size: "1024x1024" },
      { apiKey: "test-key" },
      () => jsonRes({ created: 1234567890, data: [{ url: "https://example.com/minimax.png" }] }),
      (url, init) => {
        expect(url).toBe("https://api.minimaxi.com/v1/images/generations");
        expect(init).toMatchObject({
          method: "POST",
          headers: expect.objectContaining({ Authorization: "Bearer test-key" }),
        });
      },
      (body) => expect(body.data[0].url).toBe("https://example.com/minimax.png"),
    ],
    [
      "sdwebui",
      "sdxl-base-1.0",
      { prompt: "A forest", size: "768x768", n: 2 },
      null,
      () => jsonRes({ images: ["base64sdwebui1", "base64sdwebui2"] }),
      (_url, init) => {
        const req = JSON.parse(init.body);
        expect(req.width).toBe(768);
        expect(req.height).toBe(768);
        expect(req.batch_size).toBe(2);
      },
      (body) => expect(body.data).toHaveLength(2),
    ],
    [
      "openrouter",
      "openai/dall-e-3",
      { prompt: "A city" },
      { apiKey: "test-key" },
      () => jsonRes({ created: 1234567890, data: [{ url: "https://example.com/or.png" }] }),
      (url, init) => {
        expect(url).toBe("https://openrouter.ai/api/v1/images/generations");
        expect(init.headers).toMatchObject({
          "HTTP-Referer": "https://endpoint-proxy.local",
          "X-Title": "Endpoint Proxy",
        });
      },
      (body) => expect(body.data[0].url).toBe("https://example.com/or.png"),
    ],
    [
      "vercel-ai-gateway",
      "openai/gpt-image-1",
      { prompt: "A watercolor castle", n: 1, size: "1024x1024" },
      { apiKey: "vag-test-key" },
      () =>
        jsonRes({ created: 1234567890, data: [{ url: "https://example.com/vercel-image.png" }] }),
      (url, init) => {
        expect(url).toBe("https://ai-gateway.vercel.sh/v1/images/generations");
        expect(init).toMatchObject({
          method: "POST",
          headers: expect.objectContaining({
            "Content-Type": "application/json",
            Authorization: "Bearer vag-test-key",
          }),
        });
        expect(init.body).toContain('"model":"openai/gpt-image-1"');
      },
      (body) => expect(body.data[0].url).toBe("https://example.com/vercel-image.png"),
    ],
    [
      "huggingface",
      "black-forest-labs/FLUX.1-schnell",
      { prompt: "A tree" },
      { apiKey: "test-key" },
      () =>
        new Response(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), {
          status: 200,
          headers: { "Content-Type": "image/png" },
        }),
      (url, init) => {
        expect(url).toBe("https://router.huggingface.co/fal-ai/fal-ai/flux/schnell");
        expect(init).toMatchObject({
          method: "POST",
          headers: expect.objectContaining({
            "Content-Type": "application/json",
            Authorization: "Bearer test-key",
          }),
        });
        expect(JSON.parse(init.body)).toEqual({ prompt: "A tree", sync_mode: true });
      },
      (body) => expect(body.data[0].b64_json).toBeTruthy(),
    ],
    [
      "cloudflare-ai",
      "@cf/leonardo/lucid-origin",
      { prompt: "A lighthouse", size: "1024x1536" },
      { apiKey: "cf-token", providerSpecificData: { accountId: "cf-account" } },
      () =>
        jsonRes({ result: { image: "base64cloudflare" }, success: true, errors: [], messages: [] }),
      (url, init) => {
        expect(url).toBe(
          "https://api.cloudflare.com/client/v4/accounts/cf-account/ai/run/@cf/leonardo/lucid-origin",
        );
        expect(init.headers).toMatchObject({ Authorization: "Bearer cf-token" });
      },
      (body) => expect(body.data[0].b64_json).toBe("base64cloudflare"),
    ],
  ])(
    "sends expected upstream request and normalizes %s image generation response",
    async (provider, model, body, credentials, makeUpstream, assertRequest, assertOutput) => {
      global.fetch.mockResolvedValueOnce(makeUpstream());
      const result = await handleImageGenerationCore({
        body,
        modelInfo: { provider, model },
        credentials,
        log: null,
      });
      expect(result.success).toBe(true);
      const [url, init] = global.fetch.mock.calls[0];
      assertRequest(url, init);
      assertOutput(await result.response.json());
    },
  );

  it("polls NanoBanana async task under fake clock and returns result image URL", async () => {
    global.fetch
      .mockResolvedValueOnce(jsonRes({ code: 200, data: { taskId: "task-123" } }))
      .mockResolvedValueOnce(
        jsonRes({
          data: {
            successFlag: 1,
            response: { resultImageUrl: "https://example.com/nanobanana.png" },
          },
        }),
      );

    const result = await settleUnderFakeClock(() =>
      handleImageGenerationCore({
        body: { prompt: "A robot", n: 2, size: "1024x1792" },
        modelInfo: { provider: "nanobanana", model: "nanobanana-flash" },
        credentials: { apiKey: "test-key" },
        log: null,
      }),
    );

    expect(result.success).toBe(true);
    const requestBody = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(requestBody.type).toBe("TEXTTOIAMGE");
    expect(requestBody.numImages).toBe(2);
    expect(requestBody.image_size).toBe("9:16");
    expect(global.fetch).toHaveBeenNthCalledWith(
      2,
      "https://api.nanobananaapi.ai/api/v1/nanobanana/record-info?taskId=task-123",
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: "Bearer test-key" }),
      }),
    );
    expect((await result.response.json()).data[0].url).toBe("https://example.com/nanobanana.png");
  });

  it.each(["gpt-5.6-sol", "gpt-5.6-terra", "gpt-5.6-luna"])(
    "strips -image suffix and sends Codex %s-image to /codex/responses with auth headers and image_generation tool",
    async (model) => {
      global.fetch.mockResolvedValueOnce(
        new Response(
          [
            "event: response.output_item.done",
            'data: {"item":{"type":"image_generation_call","result":"base64codeximage"}}',
            "",
            "event: response.completed",
            'data: {"response":{"usage":{"input_tokens":123,"output_tokens":456,"total_tokens":579,"input_tokens_details":{"cached_tokens":12}}}}',
            "",
            "",
          ].join("\n"),
          { status: 200, headers: { "Content-Type": "text/event-stream" } },
        ),
      );
      const usages = [];
      const res = await handleImageGenerationCore({
        body: { prompt: "A green square", size: "1024x1024", output_format: "png" },
        modelInfo: { provider: "codex", model: `${model}-image` },
        credentials: {
          accessToken: "codex-token",
          providerSpecificData: { chatgptAccountId: "account-123" },
        },
        log: null,
        onUsage: (u) => usages.push(u),
      });
      expect(res.success).toBe(true);
      expect(global.fetch).toHaveBeenCalledWith(
        "https://chatgpt.com/backend-api/codex/responses",
        expect.objectContaining({
          method: "POST",
          headers: expect.objectContaining({
            authorization: "Bearer codex-token",
            "chatgpt-account-id": "account-123",
            version: CODEX_CLI_VERSION,
          }),
        }),
      );
      const requestBody = JSON.parse(global.fetch.mock.calls[0][1].body);
      expect(requestBody.model).toBe(model);
      expect(requestBody.tools).toEqual([
        { type: "image_generation", output_format: "png", size: "1024x1024" },
      ]);
      expect((await res.response.json()).data[0].b64_json).toBe("base64codeximage");
      expect(usages).toEqual([
        { prompt_tokens: 123, completion_tokens: 456, total_tokens: 579, cached_tokens: 12 },
      ]);
    },
  );

  it("routes Codex gpt-image-2.5 to the native /codex/images/generations endpoint without Responses tools", async () => {
    global.fetch.mockResolvedValueOnce(
      jsonRes({ created: 123, data: [{ b64_json: "native-img" }] }),
    );
    const res = await handleImageGenerationCore({
      body: { prompt: "A futuristic city", size: "auto", output_format: "png" },
      modelInfo: { provider: "codex", model: "gpt-image-2.5" },
      credentials: {
        accessToken: "codex-token",
        providerSpecificData: { chatgptAccountId: "account-123" },
      },
      log: null,
    });
    expect(res.success).toBe(true);
    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe("https://chatgpt.com/backend-api/codex/images/generations");
    expect(init.headers).toMatchObject({
      authorization: "Bearer codex-token",
      "chatgpt-account-id": "account-123",
    });
    const requestBody = JSON.parse(init.body);
    expect(requestBody.model).toBe("gpt-image-2.5");
    expect(requestBody.prompt).toBe("A futuristic city");
    expect(requestBody.tools).toBeUndefined();
    expect(requestBody.reasoning).toBeUndefined();
    expect((await res.response.json()).data[0].b64_json).toBe("native-img");
  });

  it("surfaces Codex image tool failures from response.failed when streaming to client", async () => {
    global.fetch.mockResolvedValueOnce(
      new Response(
        [
          "event: response.image_generation_call.generating",
          'data: {"item":{"type":"image_generation_call","status":"in_progress"}}',
          "",
          "event: response.failed",
          'data: {"response":{"status":"failed","error":{"message":"Complexity \'medium\' is not supported for this image model."}}}',
          "",
          "",
        ].join("\n"),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );
    const failed = await handleImageGenerationCore({
      body: { prompt: "A red apple", size: "1024x1024" },
      modelInfo: { provider: "codex", model: "gpt-image-2.5" },
      credentials: { accessToken: "codex-token", providerSpecificData: {} },
      streamToClient: true,
      log: null,
    });
    const text = await failed.response.text();
    expect(text).toContain("Complexity 'medium' is not supported for this image model.");
  });

  it("drops unsupported complexity on Codex gpt-image-2.6 models", async () => {
    global.fetch.mockResolvedValueOnce(
      new Response(
        [
          "event: response.output_item.done",
          'data: {"item":{"type":"image_generation_call","result":"base64codeximage"}}',
          "",
          "",
        ].join("\n"),
        { status: 200, headers: { "Content-Type": "text/event-stream" } },
      ),
    );
    const ok = await handleImageGenerationCore({
      body: {
        prompt: "A futuristic city",
        size: "1024x1024",
        quality: "high",
        complexity: "medium",
        output_format: "png",
      },
      modelInfo: { provider: "codex", model: "gpt-image-2.6-flare" },
      credentials: {
        accessToken: "codex-token",
        providerSpecificData: { chatgptAccountId: "account-123" },
      },
      log: null,
    });
    expect(ok.success).toBe(true);
    const sentBody = JSON.parse(global.fetch.mock.calls[0][1].body);
    expect(sentBody.tools[0]).not.toHaveProperty("complexity");
  });

  it("sends multipart FormData without a Content-Type header for Cloudflare FLUX.2", async () => {
    global.fetch.mockResolvedValueOnce(
      jsonRes({ result: { image: "base64flux2" }, success: true }),
    );
    const fluxRes = await handleImageGenerationCore({
      body: { prompt: "A mountain lake", size: "1792x1024", steps: 4 },
      modelInfo: { provider: "cloudflare-ai", model: "@cf/black-forest-labs/flux-2-klein-9b" },
      credentials: { apiKey: "cf-token", providerSpecificData: { accountId: "cf-account" } },
      log: null,
    });
    expect(fluxRes.success).toBe(true);
    const [, init] = global.fetch.mock.calls[0];
    expect(init.headers).not.toHaveProperty("Content-Type");
    expect(init.body).toBeInstanceOf(FormData);
    expect(init.body.get("prompt")).toBe("A mountain lake");
    expect(init.body.get("width")).toBe("1792");
    expect(init.body.get("height")).toBe("1024");
    expect(init.body.get("steps")).toBe("4");
  });

  it("resolves Cloudflare img2img and inpainting URL inputs via fetchImageAsBase64 before sending", async () => {
    const dataUrl = (bytes) => ({
      url: `data:image/png;base64,${Buffer.from(bytes).toString("base64")}`,
      mimeType: "image/png",
    });
    fetchImageAsBase64
      .mockResolvedValueOnce(dataUrl([1, 2, 3]))
      .mockResolvedValueOnce(dataUrl([4, 5, 6]));
    global.fetch.mockResolvedValueOnce(
      jsonRes({ result: { image: "base64inpaint" }, success: true }),
    );
    const inpaintRes = await handleImageGenerationCore({
      body: {
        prompt: "Change to a lion",
        image: "https://example.com/source.png",
        mask_image: "https://example.com/mask.png",
        size: "512x512",
      },
      modelInfo: {
        provider: "cloudflare-ai",
        model: "@cf/runwayml/stable-diffusion-v1-5-inpainting",
      },
      credentials: { apiKey: "cf-token", providerSpecificData: { accountId: "cf-account" } },
      log: null,
    });
    expect(inpaintRes.success).toBe(true);
    expect(fetchImageAsBase64).toHaveBeenNthCalledWith(1, "https://example.com/source.png");
    expect(fetchImageAsBase64).toHaveBeenNthCalledWith(2, "https://example.com/mask.png");
    const [url, init] = global.fetch.mock.calls[0];
    expect(url).toBe(
      "https://api.cloudflare.com/client/v4/accounts/cf-account/ai/run/@cf/runwayml/stable-diffusion-v1-5-inpainting",
    );
    const reqBody = JSON.parse(init.body);
    expect(reqBody.image).toEqual([1, 2, 3]);
    expect(reqBody.image_b64).toBe(Buffer.from([1, 2, 3]).toString("base64"));
    expect(reqBody.mask).toEqual([4, 5, 6]);
    expect(reqBody.mask_image).toEqual([4, 5, 6]);
    expect(reqBody.mask_b64).toBe(Buffer.from([4, 5, 6]).toString("base64"));
  });

  it("propagates provider HTTP error status and message", async () => {
    global.fetch.mockResolvedValueOnce(jsonRes({ error: { message: "Rate limit exceeded" } }, 429));
    const rateLimited = await handleImageGenerationCore({
      body: { prompt: "test" },
      modelInfo: { provider: "openai", model: "dall-e-3" },
      credentials: { apiKey: "test-key" },
      log: null,
    });
    expect(rateLimited).toMatchObject({ success: false, status: 429 });
    expect(rateLimited.error).toContain("Rate limit exceeded");
  });

  it("returns 502 on upstream network failures", async () => {
    global.fetch.mockRejectedValueOnce(new Error("Network timeout"));
    const networkErr = await handleImageGenerationCore({
      body: { prompt: "test" },
      modelInfo: { provider: "openai", model: "dall-e-3" },
      credentials: { apiKey: "test-key" },
      log: null,
    });
    expect(networkErr).toMatchObject({ success: false, status: 502 });
    expect(networkErr.error).toContain("Network timeout");
  });
});
