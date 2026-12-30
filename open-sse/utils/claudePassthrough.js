import { cleanClaudeMessages } from "@regent/providers";
import { knownClaudeSignaturesIn } from "../services/claudeThinkingStore.js";
import { warnOfUnknownSignature } from "./claudeSignature.js";

export function cleanPassedThroughRequest(body, provider) {
  const { model, messages } = body;
  const knownSignatures = knownClaudeSignaturesIn({ messages, provider, model });
  const { request, unknownSignaturePrefixes } = cleanClaudeMessages(
    body,
    provider,
    knownSignatures,
  );
  for (const prefix of unknownSignaturePrefixes) warnOfUnknownSignature(prefix, provider, model);
  return request;
}
