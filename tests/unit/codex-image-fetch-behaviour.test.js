import { afterEach, describe, expect, it, vi } from "vite-plus/test";

vi.mock("node:dns/promises", () => ({
  lookup: async (_host, opts) => {
    const rec = { address: "93.184.216.34", family: 4 };
    return opts?.all ? [rec] : rec;
  },
}));

import { CodexExecutor } from "../../open-sse/executors/codex.js";
import * as proxyFetchModule from "../../open-sse/utils/proxyFetch.js";

const IMAGE_1MB_BYTES = 1024 * 1024;
const REMOTE_URL = "https://example.com/big.jpg";
const DATA_URI = "data:image/png;base64,iVBORw0KGgo=";
const JPEG_MAGIC = [0xff, 0xd8, 0xff];

function makeImageBuffer(sizeBytes) {
  const buf = new Uint8Array(sizeBytes);
  for (let i = 0; i < JPEG_MAGIC.length; i++) buf[i] = JPEG_MAGIC[i];
  for (let i = JPEG_MAGIC.length; i < sizeBytes; i++) buf[i] = i & 0xff;
  return buf;
}

function mockImageFetch(sizeBytes) {
  const bytes = makeImageBuffer(sizeBytes);
  return {
    ok: true,
    body: {
      getReader() {
        let sent = false;
        return {
          read: async () =>
            sent ? { done: true } : ((sent = true), { done: false, value: bytes }),
          cancel: async () => {},
        };
      },
    },
  };
}

describe("CodexExecutor image handling", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("fetches 1MB remote image and inlines it as base64 data URI", async () => {
    const fetchMock = vi.fn(async () => mockImageFetch(IMAGE_1MB_BYTES));
    vi.stubGlobal("fetch", fetchMock);

    const executor = new CodexExecutor();
    const body = {
      input: [
        {
          role: "user",
          content: [
            { type: "input_text", text: "describe this" },
            { type: "image_url", image_url: { url: REMOTE_URL, detail: "high" } },
          ],
        },
      ],
    };

    await executor.prefetchImages(body);

    const imgBlock = body.input[0].content.find((c) => c.type === "input_image");
    expect(imgBlock).toBeDefined();
    expect(imgBlock.image_url.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(imgBlock.detail).toBe("high");
    expect(Buffer.from(imgBlock.image_url.split(",")[1], "base64").length).toBe(IMAGE_1MB_BYTES);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("passes through existing data URIs without calling fetch", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);

    const executor = new CodexExecutor();
    const body = {
      input: [{ role: "user", content: [{ type: "image_url", image_url: { url: DATA_URI } }] }],
    };

    await executor.prefetchImages(body);

    const imgBlock = body.input[0].content.find((c) => c.type === "input_image");
    expect(imgBlock.image_url).toBe(DATA_URI);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("falls back to original URL when remote fetch fails", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        throw new Error("network down");
      }),
    );

    const executor = new CodexExecutor();
    const body = {
      input: [{ role: "user", content: [{ type: "image_url", image_url: { url: REMOTE_URL } }] }],
    };

    await executor.prefetchImages(body);

    const imgBlock = body.input[0].content.find((c) => c.type === "input_image");
    expect(imgBlock.image_url).toBe(REMOTE_URL);
  });

  it("execute() prefetches images before sending to upstream", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => mockImageFetch(IMAGE_1MB_BYTES)),
    );

    let capturedBodyString = null;
    vi.spyOn(proxyFetchModule, "proxyAwareFetch").mockImplementation(async (_url, init) => {
      capturedBodyString = init.body;
      return { ok: true, status: 200, headers: new Map() };
    });

    const executor = new CodexExecutor();
    await executor.execute({
      model: "gpt-5.3-codex",
      body: {
        input: [{ role: "user", content: [{ type: "image_url", image_url: { url: REMOTE_URL } }] }],
      },
      stream: true,
      credentials: { accessToken: "test" },
    });

    expect(capturedBodyString).toBeTypeOf("string");
    const parsed = JSON.parse(capturedBodyString);
    const imgBlock = parsed.input[0].content.find((c) => c.type === "input_image");
    expect(imgBlock.image_url.startsWith("data:image/jpeg;base64,")).toBe(true);
  });
});
