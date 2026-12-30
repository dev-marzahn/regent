import { arch, platform } from "os";
import { claudeCodeHeaders, customAnthropicHeaders } from "@regent/providers";
import { isAnthropicCompatible } from "../providers/anthropicCompatible.js";
import { isClaudeOAuthToken, reachesAnthropicItself } from "./claudeCodeRequest.js";

function headersByName(provider, model, request, credentials) {
  const chat = {
    model,
    request,
    clientHeaders: credentials?.rawHeaders,
    hasSubscriptionToken: isClaudeOAuthToken(credentials),
  };
  if (provider === "claude") return claudeCodeHeaders(chat, platform(), arch());
  if (isAnthropicCompatible(provider) && model.startsWith("claude-")) {
    return customAnthropicHeaders(chat, reachesAnthropicItself(provider, credentials));
  }
  return [];
}

export function claudeHeadersFor(provider, model, request, credentials) {
  return model ? Object.fromEntries(headersByName(provider, model, request, credentials)) : {};
}
