import { AEAD_AES_256_GCM, CipherSuite, KDF_HKDF_SHA256, KEM_DHKEM_X25519_HKDF_SHA256 } from "hpke";

export const SEALED_REQUEST_TYPE = "application/vnd.regent.sealed-request";
const SEALED_RESPONSE_TYPE = "application/vnd.regent.sealed-response";

const utf8 = (text) => new TextEncoder().encode(text);
const REQUEST_LABEL = utf8("regent sealed request v1");
const RESPONSE_LABEL = utf8("regent sealed response v1");
const FINAL_CHUNK = utf8("final");
const INNER_CHUNK = new Uint8Array(0);

const KEY_BYTES = 32;
const RESPONSE_NONCE_BYTES = 32;
const LENGTH_BYTES = 4;
const TAG_BYTES = 16;
const MAX_CHUNK_BYTES = 16_384;
const FINAL_LENGTH = 0;
const STATUSES_WITHOUT_BODY = new Set([204, 205, 304]);

const suite = new CipherSuite(KEM_DHKEM_X25519_HKDF_SHA256, KDF_HKDF_SHA256, AEAD_AES_256_GCM);

export class SealedTransportError extends Error {
  name = "SealedTransportError";
}

const toBase64url = (bytes) => Buffer.from(bytes).toString("base64url");
const fromBase64url = (text) => new Uint8Array(Buffer.from(text, "base64url"));

export function isPublicKey(text) {
  if (typeof text !== "string") return false;
  const bytes = fromBase64url(text);
  return bytes.length === KEY_BYTES && toBase64url(bytes) === text;
}

export async function generateKeyPair() {
  const { publicKey, privateKey } = await suite.GenerateKeyPair(true);
  return {
    publicKey: toBase64url(await suite.SerializePublicKey(publicKey)),
    privateKey: toBase64url(await suite.SerializePrivateKey(privateKey)),
  };
}

const importPrivateKey = (text) => suite.DeserializePrivateKey(fromBase64url(text), true);

export async function publicKeyOf(privateKey) {
  return (await crypto.subtle.exportKey("jwk", await importPrivateKey(privateKey))).x;
}

export function responseWith(status, contentType, body) {
  return new Response(STATUSES_WITHOUT_BODY.has(status) ? null : body, {
    status,
    headers: contentType ? { "content-type": contentType } : {},
  });
}

export async function sealRequest(publicKey, bytes) {
  if (!isPublicKey(publicKey)) throw new SealedTransportError("The public key isn't valid.");
  try {
    const { encapsulatedSecret, ctx } = await suite.SetupSender(
      await suite.DeserializePublicKey(fromBase64url(publicKey)),
      { info: REQUEST_LABEL },
    );
    return {
      headers: { "content-type": SEALED_REQUEST_TYPE },
      body: Buffer.concat([encapsulatedSecret, await ctx.Seal(bytes)]),
      openResponse: (response) => openResponse(response, ctx, encapsulatedSecret),
    };
  } catch (cause) {
    throw new SealedTransportError("The request couldn't be encrypted.", { cause });
  }
}

export async function openRequest(privateKey, bytes) {
  try {
    const encapsulatedSecret = bytes.subarray(0, KEY_BYTES);
    const ctx = await suite.SetupRecipient(await importPrivateKey(privateKey), encapsulatedSecret, {
      info: REQUEST_LABEL,
    });
    return {
      body: await ctx.Open(bytes.subarray(KEY_BYTES)),
      sealResponse: (response) => sealResponse(response, ctx, encapsulatedSecret),
    };
  } catch (cause) {
    throw new SealedTransportError("The request couldn't be decrypted.", { cause });
  }
}

async function responseCipher(ctx, encapsulatedSecret, responseNonce) {
  const secret = await crypto.subtle.importKey(
    "raw",
    await ctx.Export(RESPONSE_LABEL, KEY_BYTES),
    "HKDF",
    false,
    ["deriveKey", "deriveBits"],
  );
  const salt = Buffer.concat([encapsulatedSecret, responseNonce]);
  const hkdf = (info) => ({ name: "HKDF", hash: "SHA-256", salt, info: utf8(info) });
  const [key, baseNonce] = await Promise.all([
    crypto.subtle.deriveKey(hkdf("key"), secret, { name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]),
    crypto.subtle.deriveBits(hkdf("nonce"), secret, 96),
  ]);

  let sequence = 0n;
  const nextChunk = (additionalData) => {
    const iv = new DataView(baseNonce.slice(0));
    iv.setBigUint64(4, iv.getBigUint64(4) ^ sequence++);
    return { name: "AES-GCM", iv, additionalData };
  };
  return {
    seal: (bytes, position) => crypto.subtle.encrypt(nextChunk(position), key, bytes),
    open: (bytes, position) => crypto.subtle.decrypt(nextChunk(position), key, bytes),
  };
}

function frame(length, sealed) {
  const bytes = new Uint8Array(LENGTH_BYTES + sealed.byteLength);
  new DataView(bytes.buffer).setUint32(0, length);
  bytes.set(new Uint8Array(sealed), LENGTH_BYTES);
  return bytes;
}

async function sealResponse(response, ctx, encapsulatedSecret) {
  const responseNonce = crypto.getRandomValues(new Uint8Array(RESPONSE_NONCE_BYTES));
  const cipher = await responseCipher(ctx, encapsulatedSecret, responseNonce);
  const innerFrame = async (bytes) => {
    const sealed = await cipher.seal(bytes, INNER_CHUNK);
    return frame(sealed.byteLength, sealed);
  };
  const head = { status: response.status, contentType: response.headers.get("content-type") };
  const sealer = new TransformStream({
    async start(controller) {
      controller.enqueue(responseNonce);
      controller.enqueue(await innerFrame(utf8(JSON.stringify(head))));
    },
    async transform(bytes, controller) {
      for (let offset = 0; offset < bytes.length; offset += MAX_CHUNK_BYTES) {
        controller.enqueue(await innerFrame(bytes.subarray(offset, offset + MAX_CHUNK_BYTES)));
      }
    },
    async flush(controller) {
      controller.enqueue(frame(FINAL_LENGTH, await cipher.seal(new Uint8Array(0), FINAL_CHUNK)));
    },
  });
  const body = response.body ?? new Blob([]).stream();
  return responseWith(200, SEALED_RESPONSE_TYPE, body.pipeThrough(sealer));
}

function byteReader(stream) {
  const reader = stream.getReader();
  let buffered = new Uint8Array(0);
  return {
    async take(length) {
      while (buffered.length < length) {
        const { done, value } = await reader.read();
        if (done) throw new Error("The encrypted reply ended early.");
        buffered = Buffer.concat([buffered, value]);
      }
      const taken = buffered.subarray(0, length);
      buffered = buffered.subarray(length);
      return taken;
    },
    async expectEnd() {
      if (buffered.length > 0 || !(await reader.read()).done) {
        throw new Error("The encrypted reply goes on after its last chunk.");
      }
    },
    cancel: (reason) => reader.cancel(reason),
  };
}

async function openResponse(response, ctx, encapsulatedSecret) {
  if (response.headers.get("content-type") !== SEALED_RESPONSE_TYPE) {
    if (!response.ok) return response;
    await response.body?.cancel();
    throw new SealedTransportError("The server's reply wasn't encrypted.");
  }

  const bytes = byteReader(response.body);
  const failWith = async (cause) => {
    await bytes.cancel().catch(() => {});
    if (cause?.name === "AbortError") return cause;
    return new SealedTransportError("The encrypted reply was changed or cut short.", { cause });
  };

  try {
    const cipher = await responseCipher(
      ctx,
      encapsulatedSecret,
      await bytes.take(RESPONSE_NONCE_BYTES),
    );
    const readInnerChunk = async () => {
      const length = Buffer.from(await bytes.take(LENGTH_BYTES)).readUInt32BE();
      if (length === FINAL_LENGTH) {
        await cipher.open(await bytes.take(TAG_BYTES), FINAL_CHUNK);
        await bytes.expectEnd();
        return null;
      }
      if (length > MAX_CHUNK_BYTES + TAG_BYTES) throw new Error("A chunk is too long.");
      return new Uint8Array(await cipher.open(await bytes.take(length), INNER_CHUNK));
    };

    const { status, contentType } = JSON.parse(new TextDecoder().decode(await readInnerChunk()));
    const body = new ReadableStream({
      async pull(controller) {
        try {
          const chunk = await readInnerChunk();
          if (chunk) controller.enqueue(chunk);
          else controller.close();
        } catch (error) {
          controller.error(await failWith(error));
        }
      },
      cancel: bytes.cancel,
    });
    return responseWith(status, contentType, body);
  } catch (error) {
    throw await failWith(error);
  }
}
