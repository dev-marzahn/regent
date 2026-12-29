import { RESPONSES_SECOND_FAILURE_WAIT_MS } from "../../config/runtimeConfig.js";
import { FORMATS } from "../../translator/formats.js";
import { isFullyExplained, mergeFailures, reportedError } from "../../utils/responsesFailure.js";
import { isResponsesFailure, RESPONSES_ERROR_EVENT } from "../../utils/responsesStreamHelpers.js";
import { formatSSE } from "../../utils/streamHelpers.js";
import { eventInLine } from "./eventLine.js";

const END = { done: true };

const endsTheResponse = (failure) => failure.type !== RESPONSES_ERROR_EVENT;
const errorOf = (failure) => reportedError(failure.type, failure);

const isConclusive = (failure) => endsTheResponse(failure) && isFullyExplained(errorOf(failure));

function asOneFailure([first, second]) {
  if (!second) return first;
  const error = mergeFailures(errorOf(first), errorOf(second));
  const ending = [first, second].find(endsTheResponse);
  if (!ending) {
    const { sequence_number } = first;
    const event = { ...error, type: RESPONSES_ERROR_EVENT, sequence_number };
    return error.type ? { ...event, error } : event;
  }
  return { ...ending, error: undefined, response: { ...ending.response, error } };
}

function failureCollector() {
  const failures = [];
  let eventLines = [];
  let isOver = false;

  const read = (line) => {
    if (isOver) return [];
    if (line.startsWith("event:")) {
      const unused = eventLines;
      eventLines = [line];
      return unused;
    }
    const lines = [...eventLines, line];
    const event = eventInLine(line);
    const type = eventLines[0]?.slice("event:".length).trim() || event?.type;
    eventLines = [];
    if (event && isResponsesFailure(type, event)) {
      failures.push({ ...event, type });
      isOver = failures.length > 1 || isConclusive(failures[0]);
      return [];
    }
    if (failures.length === 0) return lines;
    isOver = line.startsWith("data:");
    return [];
  };

  return { failures, read, isOver: () => isOver };
}

async function* textWithOneFailure(reader) {
  const decoder = new TextDecoder();
  const { failures, read, isOver } = failureCollector();
  let unfinishedLine = "";
  let secondFailureTimer;
  let secondFailureTimeout;

  const nextChunk = () => {
    if (failures.length === 0) return reader.read();
    secondFailureTimeout ??= new Promise((resolve) => {
      secondFailureTimer = setTimeout(resolve, RESPONSES_SECOND_FAILURE_WAIT_MS, END);
    });
    return Promise.race([reader.read().catch(() => END), secondFailureTimeout]);
  };

  let done = false;
  while (!done && !isOver()) {
    const chunk = await nextChunk();
    done = chunk.done;
    const lines = (unfinishedLine + decoder.decode(chunk.value, { stream: !done })).split("\n");
    unfinishedLine = done ? "" : lines.pop();
    const passed = lines.flatMap(read);
    if (passed.length > 0) yield passed.join("\n") + (done ? "" : "\n");
  }
  clearTimeout(secondFailureTimer);
  if (failures.length === 0) return;
  reader.cancel().catch(() => {});
  const failure = asOneFailure(failures);
  yield formatSSE({ event: failure.type, data: failure }, FORMATS.OPENAI_RESPONSES);
}

export function withOneResponsesFailure(stream) {
  const reader = stream.getReader();
  const encoder = new TextEncoder();
  const text = textWithOneFailure(reader);
  return new ReadableStream({
    async pull(controller) {
      const { done, value } = await text.next();
      if (done) controller.close();
      else controller.enqueue(encoder.encode(value));
    },
    cancel: (reason) => reader.cancel(reason),
  });
}
