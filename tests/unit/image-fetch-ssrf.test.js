import { afterAll, beforeEach, describe, expect, it, vi } from "vite-plus/test";

const records = new Map();
vi.mock("node:dns/promises", async (importOriginal) => {
  const real = await importOriginal();
  const lookup = vi.fn(async (host) => {
    if (records.has(host)) return records.get(host);
    throw Object.assign(new Error(`ENOTFOUND ${host}`), { code: "ENOTFOUND" });
  });
  return { ...real, default: { ...real, lookup }, lookup };
});

const sent = vi.hoisted(() => []);
const nextResponse = vi.hoisted(() => ({ current: null }));
vi.mock("undici", async (importOriginal) => ({
  ...(await importOriginal()),
  fetch: async (url, options = {}) => {
    sent.push({ url: String(url), dispatcher: options.dispatcher });
    if (nextResponse.current) {
      const factory = nextResponse.current;
      nextResponse.current = null;
      return factory();
    }
    return new Response(PNG, { headers: { "content-type": "image/png" } });
  },
}));

const PNG = Buffer.from("89504e470d0a1a0a0000000d4948445200000001000000010806000000", "hex");
const realFetch = globalThis.fetch;
const { isBlockedIpAddress } = await import("../../src/shared/utils/ssrfGuard.js");
await import("../../open-sse/utils/proxyFetch.js");
const { fetchImageAsBase64 } = await import("../../open-sse/translator/concerns/image.js");
const { ProxyAgent } = await import("undici");

afterAll(() => {
  globalThis.fetch = realFetch;
  vi.unstubAllEnvs();
});
beforeEach(() => {
  sent.length = 0;
  records.clear();
  nextResponse.current = null;
  vi.unstubAllEnvs();
});

const BLOCKED_V6 = [
  "::",
  "::1",
  "::ffff:7f00:1",
  "::ffff:127.0.0.1",
  "::ffff:a9fe:a9fe",
  "64:ff9b::7f00:1",
  "::7f00:1",
  "fe80::",
  "fe80::1%en0",
  "fc00::",
  "fd12:3456::1",
];
const PUBLIC_V6 = "2606:4700:4700::1111";

describe("isBlockedIpAddress", () => {
  it.each([
    ...BLOCKED_V6,
    "127.0.0.1",
    "10.1.2.3",
    "169.254.169.254",
    "100.64.0.1",
    "0.0.0.0",
    "",
    "not-an-ip",
  ])("blocks %s", (ip) => expect(isBlockedIpAddress(ip)).toBe(true));

  it.each([PUBLIC_V6, "93.184.216.34", "[2606:4700:4700::1111]"])("allows %s", (ip) =>
    expect(isBlockedIpAddress(ip)).toBe(false),
  );
});

describe("fetchImageAsBase64 SSRF and payload hardening", () => {
  it.each(["ftp://x/y.png", "data:image/png;base64,xx", "http://localhost/x.png"])(
    "rejects disallowed URL %s before fetching",
    async (url) => {
      expect(await fetchImageAsBase64(url)).toBeNull();
      expect(sent).toEqual([]);
    },
  );

  it.each([...BLOCKED_V6.map((ip) => [ip, 6]), ["10.0.0.5", 4], ["169.254.169.254", 4]])(
    "refuses host resolving to private address %s",
    async (address, family) => {
      records.set("img.example.test", [{ address, family }]);
      expect(await fetchImageAsBase64("http://img.example.test:18971/x.png")).toBeNull();
      expect(sent).toEqual([]);
    },
  );

  it("refuses when any DNS record is internal", async () => {
    records.set("img.example.test", [
      { address: PUBLIC_V6, family: 6 },
      { address: "::", family: 6 },
    ]);
    expect(await fetchImageAsBase64("http://img.example.test/x.png")).toBeNull();
    expect(sent).toEqual([]);
  });

  it("fetches a public IPv6 host using a pinned dispatcher", async () => {
    records.set("img.example.test", [{ address: PUBLIC_V6, family: 6 }]);
    const out = await fetchImageAsBase64("http://img.example.test/x.png");
    expect(out?.mimeType).toBe("image/png");
    expect(out?.url.startsWith("data:image/png;base64,")).toBe(true);
    expect(sent).toHaveLength(1);
    expect(sent[0].dispatcher).toBeDefined();
  });

  it("rejects non-image magic bytes, oversized payloads, and non-ok HTTP responses", async () => {
    records.set("example.com", [{ address: "93.184.216.34", family: 4 }]);

    nextResponse.current = () => new Response(Buffer.from("<?php system($_GET[c]); ?>"), { status: 200 });
    expect(await fetchImageAsBase64("https://example.com/evil.png")).toBeNull();

    nextResponse.current = () => new Response(Buffer.concat([PNG, Buffer.alloc(1024)]), { status: 200 });
    expect(await fetchImageAsBase64("https://example.com/big.png", { maxBytes: 100 })).toBeNull();

    nextResponse.current = () => new Response(PNG, { status: 404 });
    expect(await fetchImageAsBase64("https://example.com/404.png")).toBeNull();
  });

  it("keeps the pinned dispatcher even when HTTPS_PROXY / HTTP_PROXY are set", async () => {
    vi.stubEnv("HTTPS_PROXY", "http://127.0.0.1:1");
    vi.stubEnv("HTTP_PROXY", "http://127.0.0.1:1");
    records.set("img.example.test", [{ address: "93.184.216.34", family: 4 }]);
    for (const url of ["https://img.example.test/x.png", "http://img.example.test/x.png"]) {
      sent.length = 0;
      const out = await fetchImageAsBase64(url);
      expect(out?.mimeType).toBe("image/png");
      expect(sent).toHaveLength(1);
      expect(sent[0].dispatcher).toBeDefined();
      expect(sent[0].dispatcher).not.toBeInstanceOf(ProxyAgent);
    }
  });
});
