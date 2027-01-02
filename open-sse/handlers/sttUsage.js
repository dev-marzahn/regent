import { canonicalizeUsage } from "../utils/usageTracking.js";
import { reportedTokenCount, reportedUsageCost } from "../translator/concerns/usage.js";
import { extractUsageFromResponse } from "./chatCore/requestDetail.js";

export function openaiTranscriptionUsage(usage) {
  if (!usage || typeof usage !== "object") return null;
  return {
    ...canonicalizeUsage({
      input_tokens: reportedTokenCount(usage.input_tokens),
      output_tokens: reportedTokenCount(usage.output_tokens),
      cost_usd: reportedUsageCost(usage),
    }),
    ...audioInput(usage.input_token_details?.audio_tokens),
    ...(Number.isFinite(usage.seconds) && usage.seconds >= 0 ? { seconds: usage.seconds } : {}),
  };
}

export function geminiTranscriptionUsage(answer) {
  const usage = canonicalizeUsage(extractUsageFromResponse(answer));
  if (!usage) return null;
  const details = answer.usageMetadata?.promptTokensDetails;
  const audio = Array.isArray(details)
    ? details.find((detail) => detail?.modality === "AUDIO")
    : null;
  return { ...usage, ...audioInput(audio?.tokenCount) };
}

function audioInput(tokenCount) {
  const tokens = reportedTokenCount(tokenCount);
  return tokens ? { audio_input_tokens: tokens } : {};
}
