import { FORMATS } from "../translator/formats.js";
import { holdsAnswer } from "./replyAnswer.js";

const FORMATS_WITH_STREAMED_ERRORS = new Set([FORMATS.OLLAMA]);

const unwrapped = (body) =>
  [body]
    .flat()
    .flatMap((reply) => [reply, reply?.response])
    .filter(Boolean);

const errorOf = (reply) => reply.error || (reply.type === "error" && reply);

export function errorIn(body) {
  return unwrapped(body).map(errorOf).find(Boolean);
}

export function onlyErrorIn(body) {
  return unwrapped(body).some(holdsAnswer) ? undefined : errorIn(body);
}

export function errorInStreamEvent(event, format) {
  return FORMATS_WITH_STREAMED_ERRORS.has(format) ? errorIn(event) : undefined;
}
