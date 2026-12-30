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

const toolResultsOutsideReplies = (messages) =>
  Array.isArray(messages)
    ? messages
        .filter((message) => message?.role !== "assistant")
        .flatMap((message) => message?.content)
        .filter((block) => block?.type === "tool_result")
    : [];

export function keepFailuresOf(messages, prepared) {
  const failures = toolResultsOutsideReplies(messages).map(hasFailed);
  for (const [index, result] of toolResultsOutsideReplies(prepared).entries()) {
    if (failures[index]) result[FAILED] = true;
  }
}
