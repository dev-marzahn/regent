import { isClaudeSubscriptionToken } from "@regent/providers";
import { ANTHROPIC_BETA } from "../providers/shared.js";
import { reachesAnthropicItself } from "./claudeCodeRequest.js";

export function sendsKeyOnlyAsBearer(provider, credentials) {
  return (
    reachesAnthropicItself(provider, credentials) && isClaudeSubscriptionToken(credentials.apiKey)
  );
}

export function customAnthropicCheckHeaders(provider, credentials) {
  const { apiKey } = credentials;
  const bearer = { Authorization: `Bearer ${apiKey}` };
  return sendsKeyOnlyAsBearer(provider, credentials)
    ? { ...bearer, "anthropic-beta": ANTHROPIC_BETA.OAUTH }
    : { "x-api-key": apiKey, ...bearer };
}
