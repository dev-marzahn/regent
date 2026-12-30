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
import { isAnthropicCompatible } from "../providers/anthropicCompatible.js";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { CLAUDE_CODE_ENTRYPOINT } from "../providers/shared.js";
import { claudeAccountIdOf } from "./claudeAccountId.js";
import { getClaudeCliVersion } from "./claudeCliRelease.js";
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

export function reachesAnthropicItself(provider, credentials) {
  if (provider === "claude") return true;
  if (!isAnthropicCompatible(provider)) return false;
  return isOfficialAnthropicBase(
    credentials?.runtimeTransport?.baseUrl || credentials?.providerSpecificData?.baseUrl,
  );
}

export function needsClaudeIdentity(provider, credentials) {
  return isClaudeOAuthToken(credentials) && reachesAnthropicItself(provider, credentials);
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

const withCleanParameters = (body, provider) =>
  cleanClaudeParameters(body, getCapabilitiesForModel(provider, body.model));

function signedAsClaudeCode(unbilled, provider, credentials) {
  const identified = withIdentityOf(credentials, withCleanParameters(unbilled, provider));
  return signClaudeRequest(identified, getClaudeCliVersion(), CLAUDE_CODE_ENTRYPOINT);
}

const holdsText = (value) => typeof value === "string" && value.trim() !== "";
const hasTextWithoutContent = (block) => block?.text != null && !holdsText(block.text);

function withoutBlankInstructions(body) {
  const { system, ...rest } = body;
  if (!Array.isArray(system)) return holdsText(system) ? body : rest;
  const instructions = system.filter((block) => !hasTextWithoutContent(block));
  return instructions.length > 0 ? { ...body, system: instructions } : rest;
}

export function finalizeClaudeRequest(body, provider, credentials) {
  if (!body || typeof body !== "object") return body;
  const signs = isClaudeOAuthToken(credentials);
  if (provider === "claude") {
    return signs
      ? signedAsClaudeCode(withoutClaudeBillingHeader(body), provider, credentials)
      : withCleanParameters(body, provider);
  }
  if (!isAnthropicCompatible(provider)) return body;
  const isOwnAddress = reachesAnthropicItself(provider, credentials);
  if (isOwnAddress && !signs) return body;
  const instructed = withoutBlankInstructions(withoutClaudeBillingHeader(body));
  return isOwnAddress ? signedAsClaudeCode(instructed, provider, credentials) : instructed;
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
