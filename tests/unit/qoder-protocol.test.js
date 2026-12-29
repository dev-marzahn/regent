import { describe, it, expect, beforeEach, vi } from "vite-plus/test";
import * as fc from "fast-check";
import crypto from "crypto";

const { nextUuid } = vi.hoisted(() => ({
  nextUuid: { value: null },
}));

vi.mock("uuid", async (importOriginal) => {
  const actual = await importOriginal();
  return {
    ...actual,
    v4: (...args) => nextUuid.value ?? actual.v4(...args),
  };
});
import { qoderEncodeBody } from "../../src/lib/qoder/encoding.js";
import { buildCosyHeaders, computeCosySignature } from "../../src/lib/qoder/cosy.js";
import { QoderService } from "../../src/lib/oauth/services/qoder.js";
import {
  QODER_CHAT_URL_ENCODED,
  QODER_MODEL_LIST_URL,
  QODER_MODEL_MAP,
} from "../../src/lib/qoder/constants.js";
import { PROVIDER_MODELS } from "../../open-sse/config/providerModels.js";
import { canonicalizeQoderUsage } from "../../open-sse/shared/qoder/sse.js";
import {
  rewriteQoderMessageAttachments,
  clearQoderUploadCache,
  buildMultipartFile,
} from "../../open-sse/shared/qoder/attachments.js";
import { qoderInferenceBase } from "../../open-sse/shared/qoder/constants.js";

const ALLOWED_CHARS = new Set("_doRTgHZBKcGVjlvpC,@aFSx#DPuNJme&i*MzLOEn)sUrthbf%Y^w.(kIQyXqWA!$");

describe("Qoder model map, encoding, and inference base", () => {
  it("exposes qmodel_latest in QODER_MODEL_MAP and PROVIDER_MODELS.qd", () => {
    expect(QODER_MODEL_MAP.qmodel_latest).toBe("qmodel_latest");
    expect(PROVIDER_MODELS.qd.some((model) => model.id === "qmodel_latest")).toBe(true);
  });

  it("encodes arbitrary byte buffers deterministically into the custom alphabet with base64 length", async () => {
    expect(qoderEncodeBody(Buffer.alloc(0))).toBe("");
    expect(qoderEncodeBody("hello")).toBe(qoderEncodeBody(Buffer.from("hello", "utf8")));
    expect(qoderEncodeBody("abc")).not.toBe(qoderEncodeBody("xyz"));

    await fc.assert(
      fc.property(fc.uint8Array({ minLength: 1, maxLength: 64 }), (bytes) => {
        const buf = Buffer.from(bytes);
        const encoded = qoderEncodeBody(buf);
        expect(encoded).toBe(qoderEncodeBody(buf));
        expect(encoded.length).toBe(Math.ceil(buf.length / 3) * 4);
        for (const ch of encoded) {
          expect(ALLOWED_CHARS.has(ch)).toBe(true);
        }
      }),
    );
  });

  it("routes job vs device tokens globally and routes both to CN gateway for cn region", () => {
    expect(qoderInferenceBase({ accessToken: "jt-abc" })).toContain("api2.qoder.sh");
    expect(qoderInferenceBase({ accessToken: "dt-abc" })).toContain("api3.qoder.sh");
    expect(qoderInferenceBase({ accessToken: "jt-abc" }, "cn")).toContain("gateway.qoder.com.cn");
    expect(qoderInferenceBase({ accessToken: "dt-abc" }, "cn")).toContain("gateway.qoder.com.cn");
  });
});

describe("QoderService PKCE, device flow, and expiry parsing", () => {
  it("generates S256 PKCE pairs and valid device-flow URLs", () => {
    const service = new QoderService();
    const { verifier, challenge } = service.generatePkcePair();
    expect(verifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(challenge).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(verifier).not.toBe(challenge);
    const expected = crypto
      .createHash("sha256")
      .update(verifier)
      .digest("base64")
      .replace(/=/g, "")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
    expect(challenge).toBe(expected);

    const flow = service.initiateDeviceFlow();
    const uuidRe = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
    expect(flow.codeVerifier).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(flow.verifier).toBeUndefined();
    expect(flow.nonce).toMatch(uuidRe);
    expect(flow.machineId).toMatch(uuidRe);
    expect(flow.verificationUriComplete).toMatch(/^https:\/\/qoder\.com\/device\/selectAccounts\?/);
    expect(flow.verificationUriComplete).toContain("challenge_method=S256");
    expect(flow.verificationUriComplete).toContain(`nonce=${flow.nonce}`);
    expect(flow.verificationUriComplete).toContain(`machine_id=${flow.machineId}`);
  });

  it("parses numeric, numeric-string, RFC3339, expiresIn, and fallback expiries", () => {
    const future = Date.now() + 60_000;
    expect(QoderService.parseExpiry(future, undefined)).toBe(future);
    expect(QoderService.parseExpiry(String(future), undefined)).toBe(future);
    expect(QoderService.parseExpiry("2030-01-02T03:04:05Z", undefined)).toBe(
      Date.parse("2030-01-02T03:04:05Z"),
    );
    expect(QoderService.parseExpiry("1700000000", undefined)).toBe(1_700_000_000);

    const before = Date.now();
    const in60 = QoderService.parseExpiry(undefined, 60);
    const immediate = QoderService.parseExpiry(undefined, 0);
    const missing = QoderService.parseExpiry(undefined, undefined);
    const invalid = QoderService.parseExpiry("not-a-date", -5);
    const after = Date.now();

    expect(in60).toBeGreaterThanOrEqual(before + 60_000);
    expect(in60).toBeLessThanOrEqual(after + 60_000);
    expect(immediate).toBeGreaterThanOrEqual(before);
    expect(immediate).toBeLessThanOrEqual(after);
    const thirtyDays = 30 * 24 * 60 * 60 * 1000;
    expect(Math.abs(missing - (before + thirtyDays))).toBeLessThan(5_000);
    expect(Math.abs(invalid - (before + thirtyDays))).toBeLessThan(5_000);
  });
});

describe("buildCosyHeaders", () => {
  const creds = {
    userId: "test-user-id",
    authToken: "dt-test-token",
    name: "Test",
    email: "test@example.com",
    machineId: "fixed-machine-id",
  };

  it("emits all required Cosy headers, MD5 body hash, stripped sigPath, and fresh request id", () => {
    const emptyHeaders = buildCosyHeaders(Buffer.alloc(0), QODER_MODEL_LIST_URL, creds);
    for (const key of [
      "Authorization",
      "Cosy-Key",
      "Cosy-User",
      "Cosy-Date",
      "Cosy-Version",
      "Cosy-Machineid",
      "Cosy-Machinetoken",
      "Cosy-Machinetype",
      "Cosy-Machineos",
      "Cosy-Clienttype",
      "Cosy-Clientip",
      "Cosy-Bodyhash",
      "Cosy-Bodylength",
      "Cosy-Sigpath",
      "Cosy-Data-Policy",
      "Login-Version",
      "X-Request-Id",
    ]) {
      expect(emptyHeaders[key], `missing header ${key}`).toBeDefined();
    }
    expect(emptyHeaders.Authorization).toMatch(/^Bearer COSY\.[A-Za-z0-9+/=]+\.[a-f0-9]{32}$/);
    expect(emptyHeaders["Cosy-Sigpath"]).toBe("/api/v2/model/list");
    expect(emptyHeaders["Cosy-Bodyhash"]).toBe("d41d8cd98f00b204e9800998ecf8427e");
    expect(emptyHeaders["Cosy-Bodylength"]).toBe("0");
    expect(emptyHeaders["Cosy-Machineid"]).toBe("fixed-machine-id");
    expect(emptyHeaders["Cosy-Machinetoken"]).toBe("fixed-machine-id");
    expect(emptyHeaders["Cosy-User"]).toBe("test-user-id");

    const payload = Buffer.from("hello qoder", "utf8");
    const a = buildCosyHeaders(payload, QODER_CHAT_URL_ENCODED, creds);
    const b = buildCosyHeaders(payload, QODER_CHAT_URL_ENCODED, creds);
    expect(a["Cosy-Sigpath"]).toBe("/api/v2/service/pro/sse/agent_chat_generation");
    expect(a["Cosy-Bodyhash"]).toBe("7ebedb356b7ef87dcba445b69204fc88");
    expect(a["Cosy-Bodylength"]).toBe("11");
    expect(a["X-Request-Id"]).not.toBe(b["X-Request-Id"]);
  });

  it("produces deterministic fixed signatures for fixed inputs", () => {
    expect(
      computeCosySignature({
        payloadB64: "eyJ2ZXJzaW9uIjoidjEifQ==",
        cosyKey: "fixed-cosy-key",
        timestamp: "1700000000",
        body: Buffer.from("multipart body", "utf8"),
        sigPath: "/api/v2/model/list",
      }),
    ).toBe("d93dfd69f95b0cb047497c3ea1d91370");

    expect(
      computeCosySignature({
        payloadB64: "eyJ2ZXJzaW9uIjoidjEifQ==",
        cosyKey: "fixed-cosy-key",
        timestamp: "1700000000",
        body: Buffer.from("14", "ascii"),
        sigPath: "/api/v2/model/list",
      }),
    ).toBe("2275387bda401d5a240193d24dcbb917");
  });

  it("supports custom signatureBody while keeping Cosy-Bodyhash and Cosy-Bodylength tied to body", () => {
    const body = Buffer.from("multipart body", "utf8");
    const signatureBody = Buffer.from("14", "ascii");
    vi.spyOn(Date, "now").mockReturnValue(1_700_000_000_000);
    vi.spyOn(crypto, "publicEncrypt").mockReturnValue(Buffer.from("fixed-cosy-key"));
    nextUuid.value = "11111111-1111-4111-8111-111111111111";
    let headers;
    let defaultHeaders;
    try {
      headers = buildCosyHeaders(body, QODER_MODEL_LIST_URL, creds, { signatureBody });
      defaultHeaders = buildCosyHeaders(body, QODER_MODEL_LIST_URL, creds);
    } finally {
      nextUuid.value = null;
      vi.restoreAllMocks();
    }

    expect(headers["Cosy-Date"]).toBe("1700000000");
    expect(headers["Cosy-Key"]).toBe("Zml4ZWQtY29zeS1rZXk=");
    expect(headers["Cosy-Bodyhash"]).toBe("b6ad3f1edd348582e829c1c38d7d3b3b");
    expect(headers["Cosy-Bodylength"]).toBe("14");
    expect(headers.Authorization.split(".")[2]).toBe("2a897e2958a0b35a8032f2e0ecd5f318");
    expect(defaultHeaders.Authorization.split(".")[2]).toBe("c920017364f20ba77c2a18c4ed276e75");

    const autoMachine = buildCosyHeaders(Buffer.alloc(0), QODER_MODEL_LIST_URL, {
      ...creds,
      machineId: "",
    });
    expect(autoMachine["Cosy-Machineid"]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(() =>
      buildCosyHeaders(Buffer.alloc(0), QODER_MODEL_LIST_URL, { ...creds, userId: "" }),
    ).toThrow(/user id is empty/);
    expect(() =>
      buildCosyHeaders(Buffer.alloc(0), QODER_MODEL_LIST_URL, { ...creds, authToken: "" }),
    ).toThrow(/auth token is empty/);
  });
});

describe("Qoder usage canonicalization and attachment rewriting", () => {
  beforeEach(() => clearQoderUploadCache());

  it("canonicalizes usage with cached tokens and returns null when empty", () => {
    expect(canonicalizeQoderUsage(null)).toBeNull();
    expect(canonicalizeQoderUsage({})).toBeNull();
    expect(
      canonicalizeQoderUsage({
        prompt_tokens: 50,
        completion_tokens: 5,
        prompt_tokens_details: { cached_tokens: 12 },
      }),
    ).toMatchObject({
      prompt_tokens: 50,
      cached_tokens: 12,
      prompt_tokens_details: { cached_tokens: 12 },
      total_tokens: 55,
    });
  });

  it("uploads data-URI images, skips remote URLs, stubs non-image files and failed oversized images, and builds multipart", async () => {
    const imgMessages = [
      {
        role: "user",
        content: [
          { type: "text", text: "see this" },
          { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
          { type: "image_url", image_url: { url: "https://example.com/a.png" } },
        ],
      },
    ];
    const stats = await rewriteQoderMessageAttachments(imgMessages, {
      uploadFn: async ({ buffer, mediaType }) => {
        expect(Buffer.isBuffer(buffer)).toBe(true);
        expect(mediaType).toBe("image/png");
        return "https://cdn.qoder.example/img.png";
      },
    });
    expect(imgMessages[0].content).toEqual([
      { type: "text", text: "see this" },
      { type: "image_url", image_url: { url: "https://cdn.qoder.example/img.png" } },
      { type: "image_url", image_url: { url: "https://example.com/a.png" } },
    ]);
    expect(stats.imageUrls).toEqual([
      "https://cdn.qoder.example/img.png",
      "https://example.com/a.png",
    ]);

    const pdfB64 = "A".repeat(200);
    const fileMessages = [
      {
        role: "user",
        content: [
          { type: "text", text: "read this" },
          {
            type: "file",
            file: { filename: "big.pdf", file_data: `data:application/pdf;base64,${pdfB64}` },
          },
        ],
      },
    ];
    await rewriteQoderMessageAttachments(fileMessages, {
      uploadFn: async () => {
        throw new Error("should not upload PDFs");
      },
    });
    expect(JSON.stringify(fileMessages)).toContain("[file omitted: big.pdf");
    expect(JSON.stringify(fileMessages)).not.toContain(pdfB64);

    const big = "A".repeat(700_000);
    const bigMessages = [
      {
        role: "user",
        content: [{ type: "image_url", image_url: { url: `data:image/png;base64,${big}` } }],
      },
    ];
    await rewriteQoderMessageAttachments(bigMessages, {
      uploadFn: async () => {
        throw new Error("upstream 413");
      },
    });
    const bigWire = JSON.stringify(bigMessages);
    expect(bigWire).toContain("[file omitted:");
    expect(bigWire).not.toContain(big);
    expect(Buffer.byteLength(bigWire, "utf8")).toBeLessThan(4096);

    const { boundary, body } = buildMultipartFile(Buffer.from("hi"), {
      fileName: "image.png",
      mediaType: "image/png",
    });
    const text = body.toString("latin1");
    expect(text).toContain('name="file"');
    expect(text).toContain('filename="image.png"');
    expect(text).toContain(`--${boundary}`);
  });
});
