import { mapStainlessArch, mapStainlessOs } from "../providers/shared.js";
import { selectClaudeBeta } from "./claudeBeta.js";
import { detectClaudeCodeRequest } from "./claudeCodeDetection.js";
import { isOfficialAnthropicBase } from "./claudeFingerprint.js";
import { headerValue, setHeader } from "./claudeHeaders.js";
import { isClaudeOAuthToken } from "./claudeIdentity.js";

const CLAUDE_REQUEST_HEADER_NAMES = [
  "x-client-request-id",
  "x-claude-code-agent-id",
  "x-claude-code-parent-agent-id",
];

export function applyClaudeFingerprintHeaders(headers, credentials, body) {
  if (!headers) return;
  headers["X-Stainless-Arch"] = mapStainlessArch();
  headers["X-Stainless-Os"] = mapStainlessOs();
  if (!detectClaudeCodeRequest(credentials?.rawHeaders || {}, body).confirmed) return;
  for (const name of CLAUDE_REQUEST_HEADER_NAMES) {
    const value = headerValue(credentials?.rawHeaders, name);
    if (value) setHeader(headers, name, value);
  }
}

export function applyClaudeRequestHeaders(headers, provider, model, body, credentials) {
  const isClaudeModel = typeof model === "string" && model.startsWith("claude-");
  if (
    !headers ||
    !model ||
    (provider !== "claude" && !(provider?.startsWith?.("anthropic-compatible-") && isClaudeModel))
  )
    return;

  const baseUrl =
    credentials?.runtimeTransport?.baseUrl || credentials?.providerSpecificData?.baseUrl || "";
  if (provider === "claude" || isOfficialAnthropicBase(baseUrl)) {
    headers["Accept"] = "application/json";
    headers["Accept-Encoding"] = "gzip, deflate, br, zstd";
  }
  headers["Anthropic-Beta"] = selectClaudeBeta(model, body, {
    oauth: isClaudeOAuthToken(credentials),
    clientBeta: credentials?.rawHeaders?.["anthropic-beta"],
    rawHeaders: credentials?.rawHeaders,
    firstParty: provider === "claude",
  });
  if (provider === "claude") applyClaudeFingerprintHeaders(headers, credentials, body);
}
