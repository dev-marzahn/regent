import { createHash, randomBytes, randomUUID } from "crypto";
import {
  hasClaudeBillingHeader,
  signClaudeRequest,
  withClaudeBillingHeader,
  withoutClaudeBillingHeader,
} from "@regent/providers";
import { getCapabilitiesForModel } from "../providers/capabilities.js";
import { CLAUDE_CODE_ENTRYPOINT } from "../providers/shared.js";
import { getClaudeCliVersion } from "./claudeCliVersion.js";
import {
  UUID_PATTERN,
  deriveUuid,
  ensureClaudeIdentityPrompt,
  isClaudeOAuthToken,
  isOfficialAnthropicBase,
  rebuildClaudeUserId,
} from "./claudeIdentity.js";

function isThinkingActive(body) {
  const type = body?.thinking?.type;
  return type === "enabled" || type === "adaptive";
}

function isForcedToolChoice(toolChoice) {
  return toolChoice === "any" || toolChoice?.type === "any" || toolChoice?.type === "tool";
}

function autoToolChoice(toolChoice) {
  const disableParallel = toolChoice?.disable_parallel_tool_use;
  return { type: "auto", ...(disableParallel !== undefined ? { disable_parallel_tool_use: disableParallel } : {}) };
}

export function sanitizeClaudeRequestParams(body, provider) {
  if (!body || typeof body !== "object") return body;
  const caps = getCapabilitiesForModel(provider, body.model);
  let result = body;
  const edit = () => (result === body ? (result = { ...body }) : result);

  if (isForcedToolChoice(body.tool_choice) && (caps.forcedToolChoice === false || isThinkingActive(body))) {
    if (caps.forcedToolChoice === false || caps.thinkingCanDisable === false) {
      edit().tool_choice = autoToolChoice(body.tool_choice);
    } else {
      delete edit().thinking;
      if (body.output_config && typeof body.output_config === "object" && body.output_config.effort !== undefined) {
        const { effort, ...rest } = body.output_config;
        if (Object.keys(rest).length) result.output_config = rest;
        else delete result.output_config;
      }
    }
  }

  if (result.top_k !== undefined) delete edit().top_k;
  if (result.top_p !== undefined) {
    const lowTopP = typeof result.top_p !== "number" || result.top_p < 0.95;
    if ((isThinkingActive(result) && lowTopP) || result.temperature !== undefined) delete edit().top_p;
  }
  return result;
}

export function finalizeClaudeRequest(body, provider, configFormat, credentials) {
  if (!body || typeof body !== "object" || configFormat !== "claude") return body;
  if (provider !== "claude" && !provider?.startsWith?.("anthropic-compatible-")) return body;

  const baseUrl = credentials?.runtimeTransport?.baseUrl || credentials?.providerSpecificData?.baseUrl || "";
  const officialAnthropic = provider === "claude" || isOfficialAnthropicBase(baseUrl);
  if (!officialAnthropic) return withoutClaudeBillingHeader(body);

  body = sanitizeClaudeRequestParams(body, provider);
  if (!isClaudeOAuthToken(credentials)) return body;

  const withIdentity = rebuildClaudeUserId(ensureClaudeIdentityPrompt(withoutClaudeBillingHeader(body)), credentials);
  return signClaudeRequest(withIdentity, getClaudeCliVersion(), CLAUDE_CODE_ENTRYPOINT);
}

function toSessionUuid(sessionId) {
  const clean = typeof sessionId === "string" ? sessionId.replace(/^claude:/i, "").trim() : "";
  if (!clean) return randomUUID();
  return UUID_PATTERN.test(clean) ? clean.toLowerCase() : deriveUuid(`session:${clean}`);
}

function generateFakeUserID(sessionId, apiKey) {
  const deviceId = apiKey ? createHash("sha256").update(`device:${apiKey}`).digest("hex") : randomBytes(32).toString("hex");
  const accountUuid = apiKey ? deriveUuid(`account:${apiKey}`) : randomUUID();
  const sessionUuid = toSessionUuid(sessionId);
  return `{"device_id":"${deviceId}","account_uuid":"${accountUuid}","session_id":"${sessionUuid}"}`;
}

function withUuidSession(userId) {
  if (typeof userId !== "string" || userId[0] !== "{") return userId;
  try {
    const parsed = JSON.parse(userId);
    const sid = parsed?.session_id;
    if (typeof sid !== "string" || UUID_PATTERN.test(sid)) return userId;
    return JSON.stringify({ ...parsed, session_id: toSessionUuid(sid) });
  } catch {
    return userId;
  }
}

export function applyCloaking(body, apiKey, sessionId) {
  if (!apiKey || !apiKey.includes("sk-ant-oat")) return body;

  const result = { ...body };
  if (!hasClaudeBillingHeader(body)) {
    const { system, messages } = body;
    result.system = withClaudeBillingHeader({ system, messages }, getClaudeCliVersion(), CLAUDE_CODE_ENTRYPOINT).system;
  }

  const existingUserId = result.metadata?.user_id;
  if (!existingUserId) {
    result.metadata = { ...result.metadata, user_id: generateFakeUserID(sessionId, apiKey) };
  } else {
    const normalized = withUuidSession(existingUserId);
    if (normalized !== existingUserId) result.metadata = { ...result.metadata, user_id: normalized };
  }

  return result;
}
