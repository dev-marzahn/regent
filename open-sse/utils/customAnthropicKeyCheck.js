import { SealedTransportError } from "../../sealed-server/protocol.js";
import { getExecutor } from "../executors/index.js";
import { ANTHROPIC_API_VERSION } from "../providers/shared.js";
import { customAnthropicCheckHeaders } from "./customAnthropicKey.js";
import { redactorFor } from "./maskSecrets.cjs";
import { isKeyRefusal, isServerError } from "./replyStatus.js";

export const KEY_NOT_CHECKED_PROXY_FAILED =
  "Key not checked: proxy failed. Check the account's proxy.";

export class AddressNotAllowedError extends Error {}

const FALLBACK_MODEL = "claude-3-haiku-20240307";
const STATUSES_AFTER_THE_KEY_PASSED = new Set([400, 422, 429, 529]);
const STREAMED_REPLY_START = /^data:.*"type"\s*:\s*"message_start"/m;
const WEB_PAGE_START = /^\s*<(!doctype html|html)\b/i;

const isSuccess = (status) => status >= 200 && status < 300;

function parsedJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isModelReply(text) {
  const reply = parsedJson(text);
  const isMessage = reply?.type === "message" || reply?.role === "assistant";
  return (isMessage && Array.isArray(reply.content)) || STREAMED_REPLY_START.test(text);
}

function anthropicErrorIn(text) {
  const reply = parsedJson(text);
  return reply?.type === "error" ? reply.error : null;
}

function namesModel(message, model) {
  const literalModel = model.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return new RegExp(`(?<![\\w-])${literalModel}(?![\\w-]|\\.\\w)`).test(message);
}

function isKeyAccepted({ status, text }, model) {
  if (isSuccess(status)) return isModelReply(text);
  if (STATUSES_AFTER_THE_KEY_PASSED.has(status)) return true;
  const error = anthropicErrorIn(text);
  if (status === 503) return error?.type === "overloaded_error";
  const canRefuseTheModel = status === 404 || status === 403;
  return (
    canRefuseTheModel &&
    error?.type !== "authentication_error" &&
    namesModel(error?.message ?? "", model)
  );
}

function isWebPage({ contentType, text }) {
  return contentType.includes("text/html") || WEB_PAGE_START.test(text);
}

export const noAnswerMessage = (url, credentials) =>
  `Key not checked: no answer from ${shownAddress(url, credentials)}. Check the base URL and the key, then try again.`;

export function errorStatusMessage(status, url, credentials) {
  if (isKeyRefusal(status)) {
    return `Key refused (${status}). Check that it's the right key for this service.`;
  }
  const failure = `Key not checked: ${status} from ${shownAddress(url, credentials)}.`;
  if (status === 404 || status === 405) return `${failure} Check the base URL.`;
  return isServerError(status) ? `${failure} Try again later.` : failure;
}

function failureMessage(answer, url, credentials) {
  const { status } = answer;
  if (!isSuccess(status)) return errorStatusMessage(status, url, credentials);
  const found = isWebPage(answer) ? "web page" : "no model reply";
  return `Key not checked: ${found} (${status}) from ${shownAddress(url, credentials)}. Check the base URL.`;
}

function shownAddress(url, credentials) {
  const isWebAddress = URL.canParse(url) && /^https?:$/.test(new URL(url).protocol);
  if (!isWebAddress) return "the base URL";
  const { origin, pathname } = new URL(url);
  return redactorFor(credentials)(origin + pathname);
}

async function textOf(reply, reportFailure) {
  try {
    return await reply.text();
  } catch (error) {
    if (reply.ok || error instanceof SealedTransportError) throw error;
    reportFailure(error);
    return "";
  }
}

export function sendOnlyIfValid(send) {
  return async (url, options) => {
    const { method, headers } = options;
    const { url: validUrl } = new Request(url, { method, headers });
    return send(validUrl, options);
  };
}

export const chatAddress = (provider, credentials) =>
  getExecutor(provider).buildUrl(null, false, 0, credentials);

export const ignoreFailure = () => {};

export async function checkCustomAnthropicKey(
  provider,
  credentials,
  defaultModel,
  send,
  reportFailure = ignoreFailure,
) {
  const url = chatAddress(provider, credentials);
  const model = defaultModel || FALLBACK_MODEL;
  try {
    const { reply, isFromService } = await send(url, {
      method: "POST",
      headers: {
        "anthropic-version": ANTHROPIC_API_VERSION,
        "content-type": "application/json",
        ...customAnthropicCheckHeaders(provider, credentials),
      },
      body: JSON.stringify({
        model,
        max_tokens: 1,
        messages: [{ role: "user", content: "test" }],
      }),
    });
    const answer = {
      status: reply.status,
      contentType: reply.headers.get("content-type")?.toLowerCase() ?? "",
      text: await textOf(reply, reportFailure),
    };
    const valid = isFromService && isKeyAccepted(answer, model);
    return { valid, error: valid ? null : failureMessage(answer, url, credentials) };
  } catch (error) {
    if (error instanceof AddressNotAllowedError) throw error;
    reportFailure(error);
    const isEncryptionFailure =
      error instanceof SealedTransportError && error.cause?.name !== "TimeoutError";
    if (isEncryptionFailure) return { valid: false, error: error.message };
    return { valid: false, error: noAnswerMessage(url, credentials) };
  }
}
