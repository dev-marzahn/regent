import { holdsAnswer } from "./replyAnswer.js";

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
