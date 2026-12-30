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
