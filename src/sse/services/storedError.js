import {
  REDACTED,
  knownSecrets,
  redactorFor,
  startOfSecretAtEnd,
} from "open-sse/utils/maskSecrets.cjs";
import { redactErrorText } from "open-sse/utils/redactReply.js";

const SHORTEST_REVEALING_START = 8;

export function storedErrorOf(account) {
  const { lastError } = account;
  if (typeof lastError !== "string") return lastError;
  const cutSecret = startOfSecretAtEnd(lastError, knownSecrets(account));
  const text =
    cutSecret.length >= SHORTEST_REVEALING_START
      ? lastError.slice(0, -cutSecret.length) + REDACTED
      : lastError;
  return redactErrorText(text, redactorFor(account));
}
