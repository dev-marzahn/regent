import { getExecutor } from "open-sse/executors/index.js";
import { getEmbeddingAdapter } from "open-sse/handlers/embeddingProviders/index.js";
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

async function unencryptedRefusal(reply) {
  if (reply.status === 401 || reply.status === 403) return { error: "API key unauthorized" };
  if (reply.status >= 500) return { error: "Server error - try again later" };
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

export async function decryptionRefusal(provider, credentials, send) {
  const { url, headers } = requestTarget(provider, credentials);
  let reply;
  const sendAndKeepReply = async (...request) => {
    reply = await send(...request);
    return reply;
  };
  try {
    const opened = await sealedFetch(sendAndKeepReply, credentials)(url, {
      method: "POST",
      headers,
      body: "{}",
    });
    if (opened === reply) return unencryptedRefusal(reply);
    await opened.body?.cancel();
    return null;
  } catch (error) {
    if (error instanceof UnencryptedReplyError) {
      return { error: error.message, keyProblem: "unencrypted" };
    }
    if (error instanceof SealedTransportError) return { error: error.message };
    throw error;
  }
}
