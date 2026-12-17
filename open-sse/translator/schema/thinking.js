export const REASONING_SUMMARY = {
  AUTO: "auto",
  CONCISE: "concise",
  DETAILED: "detailed",
  NONE: "none",
};

export const OMIT_REASONING_SUMMARY = "_omitReasoningSummary";

export const CLAUDE_THINKING_DISPLAY = {
  SUMMARIZED: "summarized",
  OMITTED: "omitted",
};

export function applyDefaultReasoningSummary(body, fallback) {
  if (
    !body ||
    typeof body !== "object" ||
    body[OMIT_REASONING_SUMMARY] === true ||
    !body.reasoning ||
    typeof body.reasoning !== "object" ||
    Array.isArray(body.reasoning) ||
    body.reasoning.summary
  ) {
    return;
  }
  body.reasoning.summary = fallback;
}
