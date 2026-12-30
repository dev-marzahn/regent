import * as fc from "fast-check";
import { beforeAll, describe, expect, it } from "vite-plus/test";
import {
  generateKeyPair,
  isPublicKey,
  openRequest,
  publicKeyOf,
  SealedTransportError,
  sealRequest,
} from "../../sealed-server/protocol.js";

const NONCE_BYTES = 32;
const encode = (text) => new TextEncoder().encode(text);

let keys;
beforeAll(async () => {
  keys = await generateKeyPair();
});

function streamOf(chunks) {
  return new ReadableStream({
    start(controller) {
      for (const chunk of chunks) controller.enqueue(chunk);
      controller.close();
    },
  });
}

async function exchange(prompt = encode("{}")) {
  const sealed = await sealRequest(keys.publicKey, prompt);
  const opened = await openRequest(keys.privateKey, sealed.body);
  return { sealed, opened };
}

async function sealedReply(opened, chunks, init = {}) {
  const reply = await opened.sealResponse(new Response(streamOf(chunks), init));
  return { headers: reply.headers, bytes: Buffer.from(await reply.arrayBuffer()) };
}

function framesOf(bytes) {
  const frames = [];
  let offset = NONCE_BYTES;
  while (offset < bytes.length) {
    const length = bytes.readUInt32BE(offset) || 16;
    frames.push(bytes.subarray(offset, offset + 4 + length));
    offset += 4 + length;
  }
  return frames;
}

async function readUntilError(response) {
  const received = [];
  let error = null;
  try {
    for await (const chunk of response.body) received.push(chunk);
  } catch (caught) {
    error = caught;
  }
  return { text: Buffer.concat(received).toString(), error };
}

function flipped(bytes, at) {
  const copy = Buffer.from(bytes);
  copy[at] ^= 1;
  return copy;
}

const withFinalMark = (frame) => Buffer.concat([Buffer.alloc(4), frame.subarray(4)]);

describe("a sealed request", () => {
  it("is recovered byte for byte", async () => {
    await fc.assert(
      fc.asyncProperty(fc.uint8Array({ maxLength: 500 }), async (bytes) => {
        const { opened } = await exchange(bytes);
        expect(Buffer.from(opened.body).equals(Buffer.from(bytes))).toBe(true);
      }),
      { numRuns: 30 },
    );
  });

  it("is recovered when it is large and not ASCII, and shows none of its text", async () => {
    const prompt = encode("Grüße an die Köchin 🔑 日本語 ".repeat(60_000));
    const { sealed, opened } = await exchange(prompt);

    expect(Buffer.from(opened.body).equals(Buffer.from(prompt))).toBe(true);
    for (const word of ["Grüße", " die ", "Köchin", "日本語"]) {
      expect(Buffer.from(sealed.body).includes(word)).toBe(false);
    }
  });

  it("can't be opened with another server's key or after a change", async () => {
    const { sealed } = await exchange();
    const other = await generateKeyPair();
    const changed = flipped(sealed.body, sealed.body.length - 1);

    await expect(openRequest(other.privateKey, sealed.body)).rejects.toThrow(SealedTransportError);
    await expect(openRequest(keys.privateKey, changed)).rejects.toThrow(SealedTransportError);
    await expect(openRequest(keys.privateKey, encode("{}"))).rejects.toThrow(SealedTransportError);
  });

  it("isn't made with an invalid public key", async () => {
    const lowOrderPoint = "A".repeat(43);
    for (const key of ["", "short", `${keys.publicKey}=`, lowOrderPoint, undefined]) {
      await expect(sealRequest(key, encode("secret prompt"))).rejects.toThrow(SealedTransportError);
    }
  });
});

describe("a public key", () => {
  it("is told apart from other text", () => {
    expect(isPublicKey(keys.publicKey)).toBe(true);
    for (const text of ["", null, keys.publicKey.slice(1), `${keys.publicKey} `, "ä".repeat(43)]) {
      expect(isPublicKey(text)).toBe(false);
    }
  });

  it("can be read back from the private key", async () => {
    expect(await publicKeyOf(keys.privateKey)).toBe(keys.publicKey);
  });
});

describe("a sealed reply", () => {
  it("comes back exactly, however the reply and the network split it", async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.array(fc.uint8Array({ maxLength: 40_000, size: "max" }), { maxLength: 4 }),
        fc.integer({ min: 7, max: 30_000 }),
        async (chunks, networkChunk) => {
          const { sealed, opened } = await exchange();
          const { headers, bytes } = await sealedReply(opened, chunks, {
            status: 429,
            headers: { "content-type": "text/event-stream; charset=utf-8" },
          });
          const pieces = [];
          for (let at = 0; at < bytes.length; at += networkChunk) {
            pieces.push(bytes.subarray(at, at + networkChunk));
          }
          const reply = await sealed.openResponse(new Response(streamOf(pieces), { headers }));

          expect(reply.status).toBe(429);
          expect(reply.headers.get("content-type")).toBe("text/event-stream; charset=utf-8");
          const received = Buffer.from(await reply.arrayBuffer());
          expect(received.equals(Buffer.concat(chunks))).toBe(true);
        },
      ),
      { numRuns: 25 },
    );
  });

  it("keeps a status that has no body", async () => {
    const { sealed, opened } = await exchange();
    const reply = await sealed.openResponse(
      await opened.sealResponse(new Response(null, { status: 204 })),
    );
    expect(reply.status).toBe(204);
  });

  it.each([
    ["a changed chunk", ([head, a, b, c, end]) => [head, a, flipped(b, 6), c, end], "one "],
    ["a changed length", ([head, a, b, c, end]) => [head, a, flipped(b, 0), c, end], "one "],
    ["swapped chunks", ([head, a, b, c, end]) => [head, a, c, b, end], "one "],
    ["a repeated chunk", ([head, a, b, c, end]) => [head, a, a, b, c, end], "one "],
    ["a missing chunk", ([head, a, , c, end]) => [head, a, c, end], "one "],
    ["a missing end", ([head, a, b, c]) => [head, a, b, c], "one two three"],
    ["a chunk cut in half", ([head, a, b]) => [head, a, b.subarray(0, 9)], "one "],
    ["a chunk passed off as the end", ([head, a, b]) => [head, a, withFinalMark(b)], "one "],
    ["a repeated end", ([head, a, b, c, end]) => [head, a, b, c, end, end], "one two three"],
  ])("gives an error for %s, after only the text before it", async (_name, tamper, before) => {
    const { sealed, opened } = await exchange();
    const { headers, bytes } = await sealedReply(opened, ["one ", "two ", "three"].map(encode));
    const tampered = [bytes.subarray(0, NONCE_BYTES), ...tamper(framesOf(bytes))];

    const reply = await sealed.openResponse(new Response(streamOf(tampered), { headers }));
    const { text, error } = await readUntilError(reply);

    expect(text).toBe(before);
    expect(error).toBeInstanceOf(SealedTransportError);
  });

  it("gives an error when its status was changed or never came", async () => {
    const { sealed, opened } = await exchange();
    const { headers, bytes } = await sealedReply(opened, [encode("answer")]);
    for (const broken of [
      flipped(bytes, NONCE_BYTES + 8),
      bytes.subarray(0, 40),
      Buffer.alloc(0),
    ]) {
      const reply = new Response(streamOf([broken]), { headers });
      await expect(sealed.openResponse(reply)).rejects.toThrow(SealedTransportError);
    }
  });

  it("can't be passed off as the reply to another request", async () => {
    const first = await exchange();
    const second = await exchange();
    const { headers, bytes } = await sealedReply(first.opened, [encode("answer")]);

    const swapped = new Response(bytes, { headers });
    await expect(second.sealed.openResponse(swapped)).rejects.toThrow(SealedTransportError);
  });

  it.each([
    ["a broken connection", new TypeError("terminated"), "SealedTransportError"],
    ["the caller's own abort", new DOMException("stopped", "AbortError"), "AbortError"],
  ])("ends with the right error after %s", async (_name, failure, expected) => {
    const { sealed, opened } = await exchange();
    const { headers, bytes } = await sealedReply(opened, [encode("answer")]);
    const parts = [bytes.subarray(0, -20)];
    const breaking = new ReadableStream({
      pull(controller) {
        if (parts.length > 0) controller.enqueue(parts.pop());
        else controller.error(failure);
      },
    });
    const reply = await sealed.openResponse(new Response(breaking, { headers }));
    const { text, error } = await readUntilError(reply);
    expect(text).toBe("answer");
    expect(error.name).toBe(expected);
  });
});

describe("a reply that isn't encrypted", () => {
  it("is refused when it claims success, without quoting it", async () => {
    const { sealed } = await exchange();
    const error = await sealed.openResponse(new Response("plain answer")).catch((e) => e);
    expect(error).toBeInstanceOf(SealedTransportError);
    expect(error.message).not.toContain("plain answer");
  });

  it("is handed on when it is the host's own error", async () => {
    const { sealed } = await exchange();
    const reply = await sealed.openResponse(new Response("starting", { status: 503 }));
    expect(reply.status).toBe(503);
    expect(await reply.text()).toBe("starting");
  });
});
