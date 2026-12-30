import { getExecutor } from "open-sse/executors/index.js";
import { getEmbeddingAdapter } from "open-sse/handlers/embeddingProviders/index.js";
import { isKeyRefusal, isServerError } from "open-sse/utils/replyStatus.js";
import { isSealedEndpoint } from "open-sse/utils/sealedEndpoint.js";
import { sealedFetch } from "open-sse/utils/sealedFetch.js";
import { isCustomEmbeddingProvider } from "@/shared/constants/providers";
import {
  isPublicKey,
  SealedTransportError,
  UnencryptedReplyError,
} from "../../sealed-server/protocol.js";

export function publicKeyRefusal(encryptionPublicKey) {
  const isUnset = encryptionPublicKey === undefined || encryptionPublicKey === "";
  if (isUnset || isPublicKey(encryptionPublicKey)) return null;
  return {
    error:
      "encryptionPublicKey must be a public key of 43 characters, as the decryption server prints it",
    keyProblem: "invalid",
  };
}

function requestTarget(provider, credentials) {
  if (isCustomEmbeddingProvider(provider)) {
    const adapter = getEmbeddingAdapter(provider);
    return {
      url: adapter.buildUrl(null, credentials),
      headers: adapter.buildHeaders(credentials),
    };
  }
  const executor = getExecutor(provider);
  const url = executor.buildUrl(null, false, 0, credentials);
  return { url, headers: executor.buildHeaders(credentials, false, url) };
}

async function decryptionFailure(reply) {
  const body = await reply.json().catch(() => null);
  if (body?.error?.code === "request_not_decryptable") {
    return {
      error: "The server couldn't decrypt the request: the public key belongs to another server",
      keyProblem: "undecryptable",
    };
  }
  return {
    error: `The server didn't decrypt the request (${reply.status}). Check the base URL and that the decryption server is running`,
  };
}

async function unencryptedRefusal(reply) {
  if (isKeyRefusal(reply.status)) return { error: "API key unauthorized" };
  if (isServerError(reply.status)) return { error: "Server error - try again later" };
  return decryptionFailure(reply);
}

async function sendSealed(send, credentials, url, options) {
  let received;
  const sendAndKeepReply = async (...request) => {
    received = await send(...request);
    return received;
  };
  const reply = await sealedFetch(sendAndKeepReply, credentials)(url, options);
  return { reply, wasEncrypted: reply !== received };
}

export function sendDecryptably(send, credentials) {
  return async (url, options) => {
    const { reply, wasEncrypted } = await sendSealed(send, credentials, url, options);
    const isFromService = wasEncrypted || !isSealedEndpoint(credentials);
    if (isFromService || isKeyRefusal(reply.status) || isServerError(reply.status)) {
      return { reply, isFromService };
    }
    throw new SealedTransportError((await decryptionFailure(reply)).error);
  };
}

export async function decryptionRefusal(provider, credentials, send) {
  const { url, headers } = requestTarget(provider, credentials);
  try {
    const { reply, wasEncrypted } = await sendSealed(send, credentials, url, {
      method: "POST",
      headers,
      body: "{}",
    });
    if (!wasEncrypted) return unencryptedRefusal(reply);
    await reply.body?.cancel();
    return null;
  } catch (error) {
    if (error instanceof UnencryptedReplyError) {
      return { error: error.message, keyProblem: "unencrypted" };
    }
    if (error instanceof SealedTransportError) return { error: error.message };
    throw error;
  }
}
