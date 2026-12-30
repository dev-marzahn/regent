import { cleanClaudeMessages } from "@regent/providers";
import { knownClaudeSignaturesIn } from "../services/claudeThinkingStore.js";
import { reachesAnthropicItself } from "./claudeCodeRequest.js";
import { warnOfUnknownSignature } from "./claudeSignature.js";

export function cleanPassedThroughRequest(body, provider, credentials) {
  const { model, messages } = body;
  const knownSignatures = knownClaudeSignaturesIn({ messages, provider, model });
  const { request, unknownSignaturePrefixes } = cleanClaudeMessages(
    body,
    provider,
    knownSignatures,
    reachesAnthropicItself(provider, credentials),
  );
  for (const prefix of unknownSignaturePrefixes) warnOfUnknownSignature(prefix, provider, model);
  return request;
}
