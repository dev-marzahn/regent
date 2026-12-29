import { RESPONSES_ERROR_EVENT } from "./responsesStreamHelpers.js";

const isFilled = (value) => value != null && value !== "";

const fillGaps = (error, other) => ({
  ...other,
  ...Object.fromEntries(Object.entries(error).filter(([, value]) => isFilled(value))),
});

export function reportedError(eventType, event) {
  const wrapped = event.response?.error ?? event.error;
  if (isFilled(wrapped)) {
    const error = typeof wrapped === "string" ? { message: wrapped } : wrapped;
    return fillGaps(error, { status: event.status, code: event.code });
  }
  if (eventType !== RESPONSES_ERROR_EVENT) return null;
  const { type: _type, sequence_number: _sequenceNumber, ...error } = event;
  return error;
}

export const mergeFailures = (first, second) =>
  first && second ? fillGaps(first, second) : (first ?? second);

export const isFullyExplained = (error) => isFilled(error?.code) && isFilled(error?.message);
