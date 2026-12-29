import { isDeepStrictEqual } from "node:util";

export function redactReplyErrors(body, redact) {
  if (Array.isArray(body)) return body.map((item) => redactReplyErrors(item, redact));
  if (!body || typeof body !== "object") return body;
  if (body.type === "error") return redact(body);
  const { error, response, choices } = body;
  return {
    ...body,
    ...(error && { error: redact(error) }),
    ...(response && { response: redactReplyErrors(response, redact) }),
    ...(choices && { choices: redactReplyErrors(choices, redact) }),
  };
}

function redactJsonText(text, redactBody, redactUnreadable) {
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    return redactUnreadable(text);
  }
  const redacted = redactBody(body);
  return isDeepStrictEqual(redacted, body) ? text : JSON.stringify(redacted);
}

export const redactErrorText = (text, redact) => redactJsonText(text, redact, redact);

export const redactReplyText = (text, redact) =>
  redactJsonText(text, (body) => redactReplyErrors(body, redact), redact);
