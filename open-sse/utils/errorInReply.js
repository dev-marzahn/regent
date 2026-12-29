import { DEFAULT_ERROR_MESSAGES } from "../config/errorConfig.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { extractReasoningText } from "../translator/concerns/reasoning.js";
import { FORMATS } from "../translator/formats.js";
import { holdsAnswer } from "./replyAnswer.js";
import { isResponsesFailure } from "./responsesStreamHelpers.js";
import { hasChoicePayload } from "./streamHelpers.js";

const FORMATS_WITH_ERRORS_HANDLED_BY_EXECUTOR = new Set([
  FORMATS.KIRO,
  FORMATS.CURSOR,
  FORMATS.COMMANDCODE,
]);
const UNEXPLAINED_FAILURE = { message: DEFAULT_ERROR_MESSAGES[HTTP_STATUS.BAD_GATEWAY] };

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
  if (FORMATS_WITH_ERRORS_HANDLED_BY_EXECUTOR.has(format)) return undefined;
  const error = errorIn(event);
  if (format !== FORMATS.OPENAI_RESPONSES) return error;
  return isResponsesFailure(event.type, event) ? (error ?? UNEXPLAINED_FAILURE) : undefined;
}

const holdsPartOfAnswer = ({ choices, candidates, message, response }) =>
  hasChoicePayload({ delta: message }) ||
  Boolean(message?.thinking) ||
  choices?.some((choice) => hasChoicePayload(choice) || extractReasoningText(choice.delta)) ||
  candidates?.some((candidate) => candidate.content?.parts?.length > 0) ||
  (response ? holdsPartOfAnswer(response) : false);

const withoutEnding = ({ choices, candidates, response, usage: _usage, ...event }) => ({
  ...event,
  ...(event.done && { done: false }),
  ...(choices && { choices: choices.map((choice) => ({ ...choice, finish_reason: null })) }),
  ...(candidates && {
    candidates: candidates.map((candidate) => ({ ...candidate, finishReason: undefined })),
  }),
  ...(response && { response: withoutEnding(response) }),
});

export function answerBesideError({ error: _error, ...event }) {
  const isEventWithoutAnswer = typeof event.type === "string";
  if (isEventWithoutAnswer) return null;
  const answer = withoutEnding(event);
  return holdsPartOfAnswer(answer) ? answer : null;
}
