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
import { stripAnthropicBillingHeader } from "../translator/concerns/message.js";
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

function signedAsClaudeCode(body, provider, credentials) {
  const unbilled = withoutClaudeBillingHeader(withCleanParameters(body, provider));
  const identified = withIdentityOf(credentials, unbilled);
  return signClaudeRequest(identified, getClaudeCliVersion(), CLAUDE_CODE_ENTRYPOINT);
}

function instructionsIn(text) {
  let billed = text;
  let instructions = stripAnthropicBillingHeader(billed);
  while (instructions !== billed) {
    billed = instructions;
    instructions = stripAnthropicBillingHeader(billed);
  }
  return instructions.trim() && instructions;
}

function withoutBillingLine(body) {
  const { system } = body;
  const instructions = Array.isArray(system)
    ? system
        .map((block) => (block?.text ? { ...block, text: instructionsIn(block.text) } : block))
        .filter((block) => block?.text !== "")
    : instructionsIn(system);
  return {
    ...body,
    system: instructions.length ? instructions : undefined,
    "x-anthropic-billing-header": undefined,
  };
}

export function finalizeClaudeRequest(body, provider, credentials) {
  if (!body || typeof body !== "object") return body;
  const signs = isClaudeOAuthToken(credentials);
  if (provider === "claude") {
    return signs
      ? signedAsClaudeCode(body, provider, credentials)
      : withCleanParameters(body, provider);
  }
  if (!isAnthropicCompatible(provider)) return body;
  if (!reachesAnthropicItself(provider, credentials)) return withoutBillingLine(body);
  return signs ? signedAsClaudeCode(withoutBillingLine(body), provider, credentials) : body;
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
