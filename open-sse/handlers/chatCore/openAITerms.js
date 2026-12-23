import { toOpenAIFinish } from "../../translator/concerns/finishReason.js";
import { toOpenAIUsage } from "../../translator/concerns/usage.js";
import { FORMATS } from "../../translator/formats.js";
import { OPENAI_FINISH } from "../../translator/schema/index.js";

const PROVIDER_TERMS = {
  [FORMATS.GEMINI]: "gemini",
  [FORMATS.GEMINI_CLI]: "gemini",
  [FORMATS.ANTIGRAVITY]: "gemini",
  [FORMATS.VERTEX]: "gemini",
  [FORMATS.CLAUDE]: "claude",
};
const OPENAI_FINISH_REASONS = new Set(Object.values(OPENAI_FINISH));

function finishReason({ finish_reason: reason, message }, terms) {
  const finish = OPENAI_FINISH_REASONS.has(reason) ? reason : toOpenAIFinish(reason, terms);
  return finish === OPENAI_FINISH.STOP && message.tool_calls ? OPENAI_FINISH.TOOL_CALLS : finish;
}

export function inOpenAITerms(completion, providerReply, providerFormat) {
  const terms = PROVIDER_TERMS[providerFormat];
  const choice = completion?.choices?.[0];
  if (!terms || !choice) return completion;
  const geminiUsage = providerReply.response?.usageMetadata ?? providerReply.usageMetadata;
  return {
    ...completion,
    choices: [{ ...choice, finish_reason: finishReason(choice, terms) }],
    usage: toOpenAIUsage(geminiUsage, "gemini") ?? completion.usage,
  };
}
