import { FORMATS } from "../../translator/formats.js";
import { redactError } from "../../utils/maskSecrets.cjs";
import { redactErrorText, redactReplyText } from "../../utils/redactReply.js";

const LINE_START = /^\s*(data:|event:)?\s*/;

function partsOf(line) {
  const [start, field] = line.match(LINE_START);
  return { start, field, value: line.slice(start.length) };
}

function streamLineRedactor(redact, format) {
  let eventName = "";
  let heldLines = [];

  const redactLineAsError = (line) => {
    const { start, value } = partsOf(line);
    return start + redactErrorText(value, redact);
  };

  const redactLine = (line) => {
    const { start, field, value } = partsOf(line);
    const mayBeAnswer = field === "data:" || (!field && format === FORMATS.OLLAMA);
    if (eventName === "error" || !mayBeAnswer) return redactLineAsError(line);
    return start + redactReplyText(value, redact);
  };

  const release = () => {
    const lines = heldLines.map(redactLine);
    heldLines = [];
    return lines;
  };

  const readUnnamedData = (line) => {
    const released = release();
    if (redactLineAsError(line) === line) return [...released, line];
    heldLines = [line];
    return released;
  };

  const read = (line) => {
    const { field, value } = partsOf(line);
    if (field === "event:") eventName = value.trim();
    if (field === "data:" && !eventName) return readUnnamedData(line);

    const isEventEnd = !field && !value;
    heldLines.push(line);
    const isWaiting = heldLines.length > 1 && !eventName && !isEventEnd;
    if (isWaiting) return [];

    const released = release();
    if (isEventEnd) eventName = "";
    return released;
  };

  return { read, release };
}

export function redactStreamErrors(sseText, redact) {
  const { read, release } = streamLineRedactor(redact);
  return [...sseText.split("\n").flatMap(read), ...release()].join("\n");
}

export function streamErrorRedactor(redact, format) {
  const { read, release } = streamLineRedactor(redact, format);
  const decoder = new TextDecoder();
  const encoder = new TextEncoder();
  let unfinishedLine = "";

  return new TransformStream({
    transform(chunk, controller) {
      const lines = (unfinishedLine + decoder.decode(chunk, { stream: true })).split("\n");
      unfinishedLine = lines.pop();
      const finished = lines.flatMap(read).map((line) => `${line}\n`);
      if (finished.length > 0) controller.enqueue(encoder.encode(finished.join("")));
    },
    flush(controller) {
      const rest = [...read(unfinishedLine + decoder.decode()), ...release()].join("\n");
      if (rest) controller.enqueue(encoder.encode(rest));
    },
  });
}

export function withRedactedFailure(response, redact) {
  const reader = response.body.getReader();
  const body = new ReadableStream({
    async pull(controller) {
      const { done, value } = await reader.read().catch((error) => {
        throw redactError(error, redact);
      });
      if (done) controller.close();
      else controller.enqueue(value);
    },
    cancel: (reason) => reader.cancel(reason),
  });
  return new Response(body, response);
}
