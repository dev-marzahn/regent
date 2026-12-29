import { describe, it, expect } from "vite-plus/test";
import * as fc from "fast-check";
import {
  resolveWsModelId,
  buildGetChatMessageRequest,
  grpcWebFrame,
  decodeCompletionChunk,
  default as WindsurfExecutor,
} from "open-sse/executors/windsurf.js";
import { PROVIDERS } from "open-sse/config/providers.js";
import windsurfRegistry from "open-sse/providers/registry/windsurf.js";

const WS_CHAT_URL =
  "https://server.codeium.com/exa.language_server_pb.LanguageServerService/GetChatMessage";

function encodeVarint(value) {
  const bytes = [];
  let v = value >>> 0;
  while (v > 0x7f) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v & 0x7f);
  return new Uint8Array(bytes);
}

function encodeLenField(fieldNum, payload) {
  const tag = encodeVarint((fieldNum << 3) | 2);
  const len = encodeVarint(payload.length);
  const out = new Uint8Array(tag.length + len.length + payload.length);
  out.set(tag, 0);
  out.set(len, tag.length);
  out.set(payload, tag.length + len.length);
  return out;
}

function encodeStringField(fieldNum, str) {
  return encodeLenField(fieldNum, new TextEncoder().encode(str));
}

function countProtobufField(buf, target) {
  let offset = 0;
  let count = 0;
  while (offset < buf.length) {
    let result = 0;
    let shift = 0;
    while (offset < buf.length) {
      const b = buf[offset++];
      result |= (b & 0x7f) << shift;
      if ((b & 0x80) === 0) break;
      shift += 7;
    }
    const fieldNum = result >>> 3;
    const wireType = result & 0x07;
    if (wireType === 2) {
      let len = 0;
      let ls = 0;
      while (offset < buf.length) {
        const b = buf[offset++];
        len |= (b & 0x7f) << ls;
        if ((b & 0x80) === 0) break;
        ls += 7;
      }
      if (fieldNum === target) count++;
      offset += len;
    } else if (wireType === 0) {
      while (offset < buf.length) {
        if ((buf[offset++] & 0x80) === 0) break;
      }
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 5) {
      offset += 4;
    } else {
      break;
    }
  }
  return count;
}

describe("Windsurf protocol and executor", () => {
  it("maps SWE, Claude 4.5, and GPT-5.x aliases while passing unknown ids through", () => {
    expect(resolveWsModelId("swe-1.6-fast")).toBe("swe-1-6-fast");
    expect(resolveWsModelId("swe-1.5")).toBe("swe-1-5");
    expect(resolveWsModelId("claude-sonnet-4.5")).toBe("MODEL_PRIVATE_2");
    expect(resolveWsModelId("claude-opus-4.5")).toBe("MODEL_CLAUDE_4_5_OPUS");
    expect(resolveWsModelId("gpt-5.5")).toBe("gpt-5-5-medium");
    expect(resolveWsModelId("gpt-5.4")).toBe("gpt-5-4-medium");
    expect(resolveWsModelId("custom-model")).toBe("custom-model");
  });

  it("wraps arbitrary byte payloads in a 5-byte gRPC-Web frame with big-endian length", async () => {
    await fc.assert(
      fc.property(fc.uint8Array({ minLength: 0, maxLength: 64 }), (payload) => {
        const frame = grpcWebFrame(payload);
        expect(frame.length).toBe(5 + payload.length);
        expect(frame[0]).toBe(0x00);
        expect(
          new DataView(frame.buffer, frame.byteOffset, frame.byteLength).getUint32(1, false),
        ).toBe(payload.length);
        expect(Array.from(frame.slice(5))).toEqual(Array.from(payload));
      }),
    );
  });

  it("builds GetChatMessage protobuf with metadata, apiKey, IDE version, and one field-4 per message", () => {
    const payload = buildGetChatMessageRequest("sk-ws-secret", "swe-1.6", [
      { role: "user", content: "hello" },
    ]);
    expect(payload[0]).toBe(0x0a);
    const asString = new TextDecoder().decode(payload);
    expect(asString).toContain("sk-ws-secret");
    expect(asString).toContain("windsurf");
    expect(asString).toContain("3.14.0");

    const one = buildGetChatMessageRequest("k", "m", [{ role: "user", content: "a" }]);
    const two = buildGetChatMessageRequest("k", "m", [
      { role: "user", content: "a" },
      { role: "assistant", content: "b" },
    ]);
    expect(countProtobufField(one, 4)).toBe(1);
    expect(countProtobufField(two, 4)).toBe(2);
  });

  it("decodes ContentChunk, ErrorChunk, DoneChunk usage, and empty unknown chunks", () => {
    expect(decodeCompletionChunk(encodeLenField(1, encodeStringField(1, "hello world")))).toEqual({
      kind: "content",
      text: "hello world",
    });
    expect(
      decodeCompletionChunk(encodeLenField(4, encodeStringField(1, "quota exhausted"))),
    ).toEqual({
      kind: "error",
      message: "quota exhausted",
    });
    const usage = new Uint8Array([
      ...encodeVarint((1 << 3) | 0),
      ...encodeVarint(42),
      ...encodeVarint((2 << 3) | 0),
      ...encodeVarint(99),
    ]);
    expect(decodeCompletionChunk(encodeLenField(3, encodeLenField(1, usage)))).toMatchObject({
      kind: "done",
      promptTokens: 42,
      completionTokens: 99,
    });
    expect(decodeCompletionChunk(new Uint8Array(0))).toEqual({ kind: "unknown" });
  });

  it("emits gRPC-Web headers, GetChatMessage URL, and keeps registry baseUrl in sync", () => {
    const ex = new WindsurfExecutor();
    expect(ex.buildUrl()).toBe(WS_CHAT_URL);
    expect(PROVIDERS.windsurf).toBeUndefined();
    expect(windsurfRegistry.transport.baseUrl).toBe(WS_CHAT_URL);

    const authHeaders = ex.buildHeaders({ accessToken: "sk-ws-abc" });
    expect(authHeaders["Content-Type"]).toBe("application/grpc-web+proto");
    expect(authHeaders.Accept).toBe("application/grpc-web+proto");
    expect(authHeaders["X-Grpc-Web"]).toBe("1");
    expect(authHeaders.Authorization).toBe("Bearer sk-ws-abc");
    expect(authHeaders["User-Agent"]).toMatch(/^windsurf\//);
    expect(ex.buildHeaders({}).Authorization).toBeUndefined();
  });
});
