import { FORMATS } from "../translator/formats.js";
import { answerBesideError, errorInStreamEvent } from "./errorInReply.js";
import { parseResponsesFailure } from "./providerError.js";
import { redactReplyErrors } from "./redactReply.js";
import { reportedError } from "./responsesFailure.js";

const chunksOf = (converted) => [converted ?? []].flat();

function asResponsesError(failure) {
  const { statusCode, message } = parseResponsesFailure(failure);
  return { ...failure, message, status: statusCode };
}

export function chatChunksUntilError({ format, redact, convert }) {
  let hasFailed = false;

  const chunksFor = (providerEvent) => {
    if (hasFailed || !providerEvent) return [];
    const event = redactReplyErrors(providerEvent, redact);
    const found = errorInStreamEvent(event, format);
    if (!found) return chunksOf(convert(event));
    hasFailed = true;
    const answer = answerBesideError(event);
    const reported = reportedError(event.type, event);
    const error =
      format === FORMATS.OPENAI_RESPONSES ? asResponsesError(reported) : (reported ?? found);
    return [...(answer ? chunksOf(convert(answer)) : []), { error }];
  };

  return { chunksFor, hasFailed: () => hasFailed };
}
