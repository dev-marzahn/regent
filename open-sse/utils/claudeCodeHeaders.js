import { arch, platform } from "os";
import { claudeCodeHeaders, clientBetaFlags, customAnthropicHeaders } from "@regent/providers";
import { isAnthropicCompatible } from "../providers/anthropicCompatible.js";
import { isClaudeOAuthToken, reachesAnthropicItself } from "./claudeCodeRequest.js";

function claudeChat(model, request, credentials) {
  return {
    model,
    request,
    clientHeaders: credentials?.rawHeaders,
    hasSubscriptionToken: isClaudeOAuthToken(credentials),
  };
}

function headersByName(provider, model, request, credentials) {
  const chat = claudeChat(model, request, credentials);
  if (provider === "claude") return claudeCodeHeaders(chat, platform(), arch());
  if (isAnthropicCompatible(provider) && model.startsWith("claude-")) {
    return customAnthropicHeaders(chat, reachesAnthropicItself(provider, credentials));
  }
  return [];
}

export function claudeHeadersFor(provider, model, request, credentials) {
  return model ? Object.fromEntries(headersByName(provider, model, request, credentials)) : {};
}

export function clientBetaFor(model, request, credentials) {
  try {
    return clientBetaFlags(claudeChat(model, request, credentials)).join(",");
  } catch {
    return credentials.rawHeaders["anthropic-beta"];
  }
}
