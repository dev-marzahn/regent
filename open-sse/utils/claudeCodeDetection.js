import { hasClaudeBillingHeader } from "@regent/providers";
import { ANTHROPIC_BETA, splitBetaFlags } from "../providers/shared.js";
import { headerValue } from "./claudeHeaders.js";

const CLAUDE_NATIVE_ENTRYPOINTS = new Set(["cli", "sdk-cli", "sdk-ts", "claude-vscode"]);
const CLAUDE_CLI_USER_AGENT = /claude-cli\/\d+\.\d+\.\d+\s+\(external,\s*([^,)]+)/i;

function hasClaudeUserId(body) {
  const userId = body?.metadata?.user_id;
  if (typeof userId !== "string" || !userId.trim()) return false;
  if (userId.startsWith("{")) {
    try {
      const parsed = JSON.parse(userId);
      return typeof parsed?.session_id === "string" && parsed.session_id.trim() !== "";
    } catch {
      return false;
    }
  }
  return /^claude:/i.test(userId);
}

export function detectClaudeCodeRequest(headers = {}, body = {}) {
  const userAgent = headerValue(headers, "user-agent");
  const entrypoint = userAgent.match(CLAUDE_CLI_USER_AGENT)?.[1]?.trim() || "";
  const xApp = headerValue(headers, "x-app").trim().toLowerCase();
  const betaFlags = splitBetaFlags(headerValue(headers, "anthropic-beta"));
  const hasClaudeCodeBeta = betaFlags.includes(ANTHROPIC_BETA.CLAUDE_CODE);
  const billing = hasClaudeBillingHeader(body);
  const userId = hasClaudeUserId(body);
  const native = CLAUDE_NATIVE_ENTRYPOINTS.has(entrypoint);
  const strong = xApp === "cli" && entrypoint !== "" && (hasClaudeCodeBeta || billing);
  return {
    confirmed: strong && native && (userId || billing),
    strong,
    native,
    entrypoint,
    hasClaudeCodeBeta,
    billing,
    userId,
  };
}
