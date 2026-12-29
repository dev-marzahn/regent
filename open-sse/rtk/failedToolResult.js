const FAILED = Symbol("failed tool result");

export function hasFailed(toolResult) {
  return toolResult.is_error === true || toolResult[FAILED] === true;
}

export function withFailureOf(toolResult, translated) {
  return hasFailed(toolResult) ? { ...translated, [FAILED]: true } : translated;
}
