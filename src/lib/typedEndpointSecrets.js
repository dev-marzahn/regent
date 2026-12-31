import { excerptWithoutSecrets, logWithoutSecrets } from "open-sse/utils/logWithoutSecrets.js";
import { REDACTED } from "open-sse/utils/maskSecrets.cjs";

function isHeaderValue(text) {
  try {
    new Headers({ authorization: text });
    return true;
  } catch {
    return false;
  }
}

function hasUserInfo(address) {
  if (!URL.canParse(address)) return false;
  const { username, password } = new URL(address);
  return Boolean(username || password);
}

function secretQuotedByFetch({ apiKey, baseUrl }) {
  if (!isHeaderValue(`Bearer ${apiKey}`)) return "the API key is an invalid header value";
  if (hasUserInfo(baseUrl)) return "the base URL has a user name or password";
  return null;
}

export function endpointCheckLog(typed) {
  const log = logWithoutSecrets(console, typed);
  const quotedSecret = secretQuotedByFetch(typed);
  return (meaning, error) =>
    log.error(
      "Error validating provider node:",
      meaning,
      quotedSecret ? `Error left out: ${quotedSecret}` : error,
    );
}

export function excerptWithoutTypedKey(text, typed) {
  const key = String(typed.apiKey).trim();
  const withoutKey = key ? text.replaceAll(key, REDACTED) : text;
  return excerptWithoutSecrets(withoutKey, typed);
}
