import { isDeepStrictEqual } from "node:util";
import { eventInLine } from "./eventLine.js";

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

function redactLine(line, redact) {
  const event = eventInLine(line);
  if (event === undefined) return redact(line);
  const redacted = redactReplyErrors(event, redact);
  return isDeepStrictEqual(redacted, event) ? line : `data: ${JSON.stringify(redacted)}`;
}

export const redactStreamErrors = (sseText, redact) =>
  sseText
    .split("\n")
    .map((line) => redactLine(line, redact))
    .join("\n");
