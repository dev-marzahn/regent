import { toOpenAIFinish } from "../../translator/concerns/finishReason.js";
import { OPENAI_FINISH } from "../../translator/schema/index.js";

const OPENAI_FINISH_REASONS = new Set(Object.values(OPENAI_FINISH));
const CUT_SHORT = new Set([OPENAI_FINISH.LENGTH, OPENAI_FINISH.CONTENT_FILTER]);

export function finishWithToolCalls(finishReason) {
  return CUT_SHORT.has(finishReason) ? finishReason : OPENAI_FINISH.TOOL_CALLS;
}

export function finishInOpenAITerms(reason, providerTerms, hasToolCalls) {
  const finishReason = OPENAI_FINISH_REASONS.has(reason)
    ? reason
    : toOpenAIFinish(reason, providerTerms);
  return hasToolCalls ? finishWithToolCalls(finishReason) : finishReason;
}
