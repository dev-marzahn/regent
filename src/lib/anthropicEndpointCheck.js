import { ANTHROPIC_API_VERSION } from "open-sse/providers/shared.js";
import { customAnthropicCheckHeaders } from "open-sse/utils/customAnthropicKey.js";
import {
  AddressNotAllowedError,
  chatAddress,
  checkCustomAnthropicKey,
  errorStatusMessage,
  noAnswerMessage,
  sendOnlyIfValid,
} from "open-sse/utils/customAnthropicKeyCheck.js";
import { isKeyRefusal } from "open-sse/utils/replyStatus.js";
import { isSealedEndpoint } from "open-sse/utils/sealedEndpoint.js";
import { decryptionRefusal, sendDecryptably } from "@/lib/encryptedEndpoint";
import { isBlockedUrlError } from "@/shared/utils/blockedUrl.js";
import { fetchPublic } from "@/shared/utils/ssrfGuard.js";

const senderWithin = (guard, timeLimitMs) =>
  sendOnlyIfValid(async (url, options) => {
    const limited = { ...options, signal: AbortSignal.timeout(timeLimitMs) };
    try {
      return await (guard ? fetchPublic(url, limited, guard) : fetch(url, limited));
    } catch (error) {
      throw isBlockedUrlError(error) ? new AddressNotAllowedError(error.message) : error;
    }
  });

function noAnswer({ credentials, reportFailure }, url, error) {
  if (error instanceof AddressNotAllowedError) throw error;
  reportFailure(error);
  return { valid: false, error: noAnswerMessage(url, credentials) };
}

async function encryptionFailure(check) {
  const { provider, credentials, send, reportFailure } = check;
  if (!isSealedEndpoint(credentials)) return null;
  try {
    const refusal = await decryptionRefusal(provider, credentials, send, reportFailure);
    return refusal && { valid: false, ...refusal };
  } catch (error) {
    return noAnswer(check, chatAddress(provider, credentials), error);
  }
}

async function modelListResult(check) {
  const { provider, credentials, send } = check;
  const url = `${credentials.providerSpecificData.baseUrl}/models`;
  const headers = {
    "anthropic-version": ANTHROPIC_API_VERSION,
    ...customAnthropicCheckHeaders(provider, credentials),
  };
  try {
    const { ok, status } = await send(url, { method: "GET", headers });
    if (ok) return { valid: true };
    if (!isKeyRefusal(status)) return null;
    return { valid: false, error: errorStatusMessage(status, url, credentials) };
  } catch (error) {
    return noAnswer(check, url, error);
  }
}

async function chatResult({ provider, credentials, model, send, reportFailure }) {
  const { valid, error } = await checkCustomAnthropicKey(
    provider,
    credentials,
    model,
    sendDecryptably(send, credentials, reportFailure),
    reportFailure,
  );
  return valid ? { valid } : { valid, error };
}

export async function checkAnthropicEndpoint({ guard, timeLimitMs, ...endpoint }) {
  const check = { ...endpoint, send: senderWithin(guard, timeLimitMs) };
  return (
    (await encryptionFailure(check)) ?? (await modelListResult(check)) ?? (await chatResult(check))
  );
}
