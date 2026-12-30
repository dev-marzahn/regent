import { randomUUID } from "node:crypto";
import {
  cleanClaudeParameters,
  hasClaudeBillingHeader,
  isClaudeSubscriptionToken,
  signClaudeRequest,
  withClaudeBillingHeader,
  withClaudeIdentity,
  withMissingClaudeUserId,
  withoutClaudeBillingHeader,
} from "@regent/providers";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { CLAUDE_CODE_ENTRYPOINT } from "../providers/shared.js";
import { claudeAccountIdOf } from "./claudeAccountId.js";
import { getClaudeCliVersion } from "./claudeCliVersion.js";
import { resolveSessionId } from "./sessionManager.js";

export function isClaudeOAuthToken(credentials) {
  return isClaudeSubscriptionToken(credentials?.accessToken || credentials?.apiKey);
}

export function isOfficialAnthropicBase(baseUrl) {
  const raw = String(baseUrl || "").trim();
  if (!raw) return true;
  try {
    const url = new URL(raw);
    return (
      url.protocol === "https:" &&
      url.hostname === "api.anthropic.com" &&
      (url.port === "" || url.port === "443")
    );
  } catch {
    return false;
  }
}

const isAnthropicCompatible = (provider) =>
  Boolean(provider?.startsWith?.("anthropic-compatible-"));

function reachesAnthropicItself(provider, credentials) {
  if (provider === "claude") return true;
  if (!isAnthropicCompatible(provider)) return false;
  return isOfficialAnthropicBase(
    credentials?.runtimeTransport?.baseUrl || credentials?.providerSpecificData?.baseUrl,
  );
}

export function needsClaudeIdentity(provider, configFormat, credentials) {
  return (
    configFormat === "claude" &&
    isClaudeOAuthToken(credentials) &&
    reachesAnthropicItself(provider, credentials)
  );
}

function withIdentityOf(credentials, body) {
  const { connectionId, refreshToken, accessToken, rawHeaders } = credentials;
  return withClaudeIdentity(
    body,
    connectionId || refreshToken || accessToken || "",
    claudeAccountIdOf(credentials),
    resolveSessionId({ headers: rawHeaders, body, connectionId, scope: "claude" }),
  );
}

export function finalizeClaudeRequest(body, provider, configFormat, credentials) {
  if (!body || typeof body !== "object" || configFormat !== "claude") return body;
  if (!reachesAnthropicItself(provider, credentials)) {
    return isAnthropicCompatible(provider) ? withoutClaudeBillingHeader(body) : body;
  }

  const cleaned = cleanClaudeParameters(body, getCapabilitiesForModel(provider, body.model));
  if (!isClaudeOAuthToken(credentials)) return cleaned;

  const identified = withIdentityOf(credentials, withoutClaudeBillingHeader(cleaned));
  return signClaudeRequest(identified, getClaudeCliVersion(), CLAUDE_CODE_ENTRYPOINT);
}

export function applyCloaking(body, token, sessionId) {
  if (!isClaudeSubscriptionToken(token)) return body;

  const { system, messages, metadata } = body;
  const billed = hasClaudeBillingHeader(body)
    ? { system }
    : withClaudeBillingHeader({ system, messages }, getClaudeCliVersion(), CLAUDE_CODE_ENTRYPOINT);
  const identified = withMissingClaudeUserId({ metadata }, token, sessionId, randomUUID());
  return { ...body, system: billed.system, metadata: identified.metadata };
}
