import { ROLE } from "../translator/schema/index.js";

const FAILED = Symbol("failed tool result");

export function hasFailed(toolResult) {
  return (
    toolResult.is_error === true || toolResult.status === "error" || toolResult[FAILED] === true
  );
}

export function geminiResponseReportsError(response) {
  return Boolean(response?.error) || response?.isError === true;
}

export function withFailureOf(toolResult, translated) {
  return hasFailed(toolResult) ? { ...translated, [FAILED]: true } : translated;
}

export function withFailuresByCallId(sentMessages, returnedMessages) {
  const failedCallIds = callIdsWithOnlyFailures(sentMessages);
  return returnedMessages.map((message) =>
    answersACall(message) && failedCallIds.has(message.tool_call_id)
      ? { ...message, [FAILED]: true }
      : message,
  );
}

function callIdsWithOnlyFailures(messages) {
  const results = messages.filter(answersACall);
  const succeeded = new Set(
    results.filter((result) => !hasFailed(result)).map((result) => result.tool_call_id),
  );
  return new Set(
    results.map((result) => result.tool_call_id).filter((callId) => !succeeded.has(callId)),
  );
}

function answersACall(message) {
  return message.role === ROLE.TOOL && Boolean(message.tool_call_id);
}
