import { prepareTranslatedClaudeRequest } from "@regent/providers";
import { DEFAULT_MAX_TOKENS } from "../config/runtimeConfig.js";
import { isAnthropicCompatible } from "../providers/anthropicCompatible.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { keepFailuresOf } from "../rtk/failedToolResult.js";
import { keptClaudeThinkingIn, knownClaudeSignaturesIn } from "../services/claudeThinkingStore.js";
import { applyCloaking } from "./claudeCodeRequest.js";
import { warnOfUnknownSignature } from "./claudeSignature.js";
import { resolveSessionId } from "./sessionManager.js";

export const isPreparedByLibrary = (provider) =>
  provider === "claude" || isAnthropicCompatible(provider);

function modelLimits(provider, model) {
  const capabilities = getCapabilitiesForModel(provider, model);
  return { ...capabilities, maxOutput: capabilities.maxOutput || DEFAULT_MAX_TOKENS };
}

export function prepareTranslatedRequest(body, provider, sender = {}) {
  const { _toolNameMap, _restoredThinking: _sentByClient, ...translated } = body;
  const { model, messages } = translated;
  const { connectionId, apiKeyId, token, rawHeaders } = sender;
  const { request, restoredThinking, unknownSignaturePrefixes } = prepareTranslatedClaudeRequest(
    translated,
    provider,
    modelLimits(provider, model),
    knownClaudeSignaturesIn({ messages, provider, model }),
    provider === "claude"
      ? keptClaudeThinkingIn({ messages, provider, model, connectionId, apiKeyId })
      : new Map(),
  );
  for (const prefix of unknownSignaturePrefixes) warnOfUnknownSignature(prefix, provider, model);
  keepFailuresOf(messages, request.messages);

  const sessionId = () =>
    sender.sessionId ||
    resolveSessionId({ headers: rawHeaders, body: request, connectionId, scope: "claude" });
  return {
    ...(token ? applyCloaking(request, token, sessionId()) : request),
    ...(_toolNameMap && { _toolNameMap }),
    ...(restoredThinking.length > 0 && { _restoredThinking: restoredThinking }),
  };
}
