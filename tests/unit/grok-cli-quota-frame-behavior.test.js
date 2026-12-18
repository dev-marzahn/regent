import { describe, expect, it } from "vite-plus/test";
import {
  decodeGrokCreditsFrame,
  probeFrameHeader,
} from "../../open-sse/services/usage/grokCliQuotaFrame.js";

function encodeVarint(value) {
  const bytes = [];
  let v = BigInt(value);
  do {
    let byte = Number(v & 0x7fn);
    v >>= 7n;
    if (v !== 0n) byte |= 0x80;
    bytes.push(byte);
  } while (v !== 0n);
  return Buffer.from(bytes);
}

function encodeTag(fieldNumber, wireType) {
  return encodeVarint((fieldNumber << 3) | wireType);
}

function encodeFixed32Field(fieldNumber, value) {
  const body = Buffer.alloc(4);
  body.writeFloatLE(value, 0);
  return Buffer.concat([encodeTag(fieldNumber, 5), body]);
}

function encodeLengthDelimited(fieldNumber, body) {
  return Buffer.concat([encodeTag(fieldNumber, 2), encodeVarint(body.length), body]);
}

function encodeVarintField(fieldNumber, value) {
  return Buffer.concat([encodeTag(fieldNumber, 0), encodeVarint(value)]);
}

function encodeTimestampField(fieldNumber, seconds, nanos) {
  const parts = [];
  if (seconds !== 0) parts.push(encodeVarintField(1, seconds));
  if (nanos !== 0) parts.push(encodeVarintField(2, nanos));
  return encodeLengthDelimited(fieldNumber, Buffer.concat(parts));
}

function encodeCreditsInfo(shape) {
  const parts = [];
  if (shape.usageRatio !== undefined) parts.push(encodeFixed32Field(1, shape.usageRatio));
  if (shape.asOfSeconds !== undefined) {
    parts.push(encodeTimestampField(4, shape.asOfSeconds, shape.asOfNanos ?? 0));
  }
  if (shape.resetSeconds !== undefined) {
    parts.push(encodeTimestampField(5, shape.resetSeconds, shape.resetNanos ?? 0));
  }
  return Buffer.concat(parts);
}

function encodeTopLevelMessage(creditsInfo) {
  return encodeLengthDelimited(1, creditsInfo);
}

function frameData(payload) {
  const header = Buffer.alloc(5);
  header[0] = 0x00;
  header.writeUInt32BE(payload.length, 1);
  return Buffer.concat([header, payload]);
}

function frameTrailer(statusText = "grpc-status:0\r\n") {
  const body = Buffer.from(statusText, "utf8");
  const header = Buffer.alloc(5);
  header[0] = 0x80;
  header.writeUInt32BE(body.length, 1);
  return Buffer.concat([header, body]);
}

const REAL_USAGE_RATIO = 1.0;
const REAL_ASOF_SECONDS = 1784221140;
const REAL_ASOF_NANOS = 867850000;
const REAL_RESET_SECONDS = 1784825940;
const REAL_RESET_NANOS = 867850000;
const PERCENT_TOLERANCE = 1e-4;

function isoFromEpoch(seconds, nanos) {
  return new Date(seconds * 1000 + Math.round(nanos / 1_000_000)).toISOString();
}

describe("decodeGrokCreditsFrame", () => {
  it("decodes real GetGrokCreditsConfig shape (nested, fixed32, Timestamp, trailer)", () => {
    const creditsInfo = encodeCreditsInfo({
      usageRatio: REAL_USAGE_RATIO,
      asOfSeconds: REAL_ASOF_SECONDS,
      asOfNanos: REAL_ASOF_NANOS,
      resetSeconds: REAL_RESET_SECONDS,
      resetNanos: REAL_RESET_NANOS,
    });
    const buffer = Buffer.concat([frameData(encodeTopLevelMessage(creditsInfo)), frameTrailer()]);

    const result = decodeGrokCreditsFrame(buffer);
    expect(result).toBeTruthy();
    expect(result.percentUsed).toBe(100);
    expect(result.resetAt).toBe(isoFromEpoch(REAL_RESET_SECONDS, REAL_RESET_NANOS));
  });

  it("ignores trailing gRPC-web trailer frame (flag 0x80)", () => {
    const creditsInfo = encodeCreditsInfo({
      usageRatio: 0.5,
      resetSeconds: REAL_RESET_SECONDS,
      resetNanos: 0,
    });
    const topMessage = encodeTopLevelMessage(creditsInfo);
    const withoutTrailer = frameData(topMessage);
    const withTrailer = Buffer.concat([frameData(topMessage), frameTrailer()]);

    const a = decodeGrokCreditsFrame(withoutTrailer);
    const b = decodeGrokCreditsFrame(withTrailer);
    expect(a).toBeTruthy();
    expect(b).toBeTruthy();
    expect(b.percentUsed).toBe(a.percentUsed);
    expect(b.resetAt).toBe(a.resetAt);
    expect(b.percentUsed).toBe(50);
  });

  it("decodes raw unframed protobuf payload", () => {
    const creditsInfo = encodeCreditsInfo({
      usageRatio: 0.75,
      resetSeconds: REAL_RESET_SECONDS,
      resetNanos: REAL_RESET_NANOS,
    });
    const payload = encodeTopLevelMessage(creditsInfo);
    expect(probeFrameHeader(payload)).toBeNull();

    const result = decodeGrokCreditsFrame(payload);
    expect(result).toBeTruthy();
    expect(Math.abs(result.percentUsed - 75)).toBeLessThan(PERCENT_TOLERANCE);
    expect(result.resetAt).toBe(isoFromEpoch(REAL_RESET_SECONDS, REAL_RESET_NANOS));
  });

  it("treats omitted usage-ratio as 0% (proto3 default)", () => {
    const creditsInfo = encodeCreditsInfo({
      resetSeconds: REAL_RESET_SECONDS,
      resetNanos: REAL_RESET_NANOS,
    });
    const result = decodeGrokCreditsFrame(frameData(encodeTopLevelMessage(creditsInfo)));
    expect(result).toBeTruthy();
    expect(result.percentUsed).toBe(0);
    expect(result.resetAt).toBe(isoFromEpoch(REAL_RESET_SECONDS, REAL_RESET_NANOS));
  });

  it("clamps usage ratio above 1.0 to percentUsed 100", () => {
    const creditsInfo = encodeCreditsInfo({ usageRatio: 1.5 });
    const result = decodeGrokCreditsFrame(frameData(encodeTopLevelMessage(creditsInfo)));
    expect(result).toBeTruthy();
    expect(result.percentUsed).toBe(100);
  });

  it.each([
    [
      "negative usage ratio",
      frameData(encodeTopLevelMessage(encodeCreditsInfo({ usageRatio: -0.1 }))),
    ],
    ["top-level field 1 not length-delimited", frameData(encodeVarintField(1, 42))],
    [
      "nested usage-ratio with unexpected wire type",
      frameData(encodeTopLevelMessage(encodeLengthDelimited(1, Buffer.from("not-a-float", "utf8")))),
    ],
    ["top-level missing field 1", frameData(encodeVarintField(9, 1))],
    [
      "truncated buffer",
      (() => {
        const buffer = frameData(
          encodeTopLevelMessage(
            encodeCreditsInfo({
              usageRatio: 0.5,
              resetSeconds: REAL_RESET_SECONDS,
              resetNanos: REAL_RESET_NANOS,
            }),
          ),
        );
        return buffer.subarray(0, buffer.length - 3);
      })(),
    ],
    ["trailer-only body", frameTrailer()],
    ["empty buffer", Buffer.alloc(0)],
  ])("returns null for %s", (_label, buffer) => {
    expect(decodeGrokCreditsFrame(buffer)).toBeNull();
  });
});

describe("probeFrameHeader", () => {
  it.each([
    [
      "declared length that exceeds body",
      (() => {
        const header = Buffer.alloc(5);
        header[0] = 0x00;
        header.writeUInt32BE(9999, 1);
        return Buffer.concat([header, Buffer.from([0x01, 0x02])]);
      })(),
    ],
    [
      "invalid compression flag",
      (() => {
        const header = Buffer.alloc(5);
        header[0] = 0x07;
        return header;
      })(),
    ],
  ])("returns null for %s", (_label, buffer) => {
    expect(probeFrameHeader(buffer)).toBeNull();
  });

  it("accepts trailer frame header (flag 0x80)", () => {
    const result = probeFrameHeader(frameTrailer());
    expect(result).toBeTruthy();
    expect(result.flag).toBe(0x80);
  });

  it("reads frame header at non-zero offset", () => {
    const creditsInfo = encodeCreditsInfo({ usageRatio: 0.5 });
    const buffer = Buffer.concat([
      frameData(encodeTopLevelMessage(creditsInfo)),
      frameTrailer(),
    ]);
    const first = probeFrameHeader(buffer);
    expect(first).toBeTruthy();
    const second = probeFrameHeader(buffer, first.payloadStart + first.payloadLength);
    expect(second).toBeTruthy();
    expect(second.flag).toBe(0x80);
  });
});
