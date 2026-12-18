import { setClaudeCliFallback } from "../utils/claudeCliVersion.js";
import { platform, arch } from "os";
// The version and the UA builder live in the MITM module (CJS): it also owns
// the intercepted-client rewrite, so both layers share one source and cannot
// drift. ESM importing CJS is natively supported; the reverse is not.
import { ANTIGRAVITY_IDE_VERSION, buildAntigravityUserAgent } from "../../src/mitm/antigravityIdeVersion.js";

// === OS/Arch helpers (Stainless fingerprint) ===
export function mapStainlessOs() {
  switch (platform()) {
    case "darwin": return "MacOS";
    case "win32": return "Windows";
    case "linux": return "Linux";
    case "freebsd": return "FreeBSD";
    default: return `Other::${platform()}`;
  }
}

export function mapStainlessArch() {
  switch (arch()) {
    case "x64": return "x64";
    case "arm64": return "arm64";
    case "ia32": return "x86";
    default: return `other::${arch()}`;
  }
}

// Anthropic API version (single source — reused across claude-format providers/executors)
export const ANTHROPIC_API_VERSION = "2023-06-01";
// Floor version only; the live value comes from npm (utils/claudeCliVersion.js)
// and outbound claude-cli/x.y.z headers are rewritten in proxyAwareFetch.
export const CLAUDE_CLI_VERSION = "2.1.337";
export const CLAUDE_CODE_ENTRYPOINT = "cli";
setClaudeCliFallback(CLAUDE_CLI_VERSION);

// Shared Claude-compatible API headers (reused across claude-format providers)
export const CLAUDE_API_HEADERS = {
  "Anthropic-Version": ANTHROPIC_API_VERSION,
  "Anthropic-Beta": "claude-code-20250219,interleaved-thinking-2025-05-14"
};

// Full Claude CLI fingerprint — required by providers that gate on client identity (e.g. agentrouter)
export const CLAUDE_CLI_SPOOF_HEADERS = {
  "Anthropic-Version": ANTHROPIC_API_VERSION,
  "Anthropic-Beta": "claude-code-20250219,oauth-2025-04-20,interleaved-thinking-2025-05-14,context-management-2025-06-27,prompt-caching-scope-2026-01-05,advanced-tool-use-2025-11-20,effort-2025-11-24,structured-outputs-2025-12-15,fast-mode-2026-02-01,redact-thinking-2026-02-12,token-efficient-tools-2026-03-28",
  "Anthropic-Dangerous-Direct-Browser-Access": "true",
  "User-Agent": `claude-cli/${CLAUDE_CLI_VERSION} (external, sdk-cli)`,
  "X-App": "cli",
  "X-Stainless-Helper-Method": "stream",
  "X-Stainless-Retry-Count": "0",
  "X-Stainless-Runtime-Version": "v24.14.0",
  "X-Stainless-Package-Version": "0.80.0",
  "X-Stainless-Runtime": "node",
  "X-Stainless-Lang": "js",
  "X-Stainless-Arch": mapStainlessArch(),
  "X-Stainless-Os": mapStainlessOs(),
  "X-Stainless-Timeout": "600"
};

export const ANTHROPIC_BETA = Object.freeze({
  CLAUDE_CODE: "claude-code-20250219",
  OAUTH: "oauth-2025-04-20",
  CONTEXT_1M: "context-1m-2025-08-07",
  INTERLEAVED_THINKING: "interleaved-thinking-2025-05-14",
  REDACT_THINKING: "redact-thinking-2026-02-12",
  THINKING_TOKEN_COUNT: "thinking-token-count-2026-05-13",
  CONTEXT_MANAGEMENT: "context-management-2025-06-27",
  PROMPT_CACHING_SCOPE: "prompt-caching-scope-2026-01-05",
  TOKEN_EFFICIENT_TOOLS: "token-efficient-tools-2026-03-28",
  MID_CONVERSATION_SYSTEM: "mid-conversation-system-2026-04-07",
  MID_CONVERSATION_OUTPUT_CONFIG: "mid-conversation-output-config-2026-07-01",
  MID_CONVERSATION_TOOL_CHANGES: "mid-conversation-tool-changes-2026-07-01",
  MID_CONVERSATION_CLEAR_AT: "mid-conversation-system-clear-at-2026-08-21",
  PER_TURN_CONTROL: "per-turn-control-2026-07-01",
  TIMING: "timing-2026-09-09",
  INLINE_TOOLS: "inline-tools-2026-09-15",
  DANGEROUS_TOOL_USE: "dangerous-tool-use-2026-09-03",
  ADVISOR_TOOL: "advisor-tool-2026-03-01",
  ADVANCED_TOOL_USE: "advanced-tool-use-2025-11-20",
  EFFORT: "effort-2025-11-24",
  SERVER_SIDE_FALLBACK: "server-side-fallback-2026-06-01",
  FALLBACK_CREDIT: "fallback-credit-2026-06-01",
  STRUCTURED_OUTPUTS: "structured-outputs-2025-12-15",
  THINKING_DISPLAY_UPDATES: "thinking-display-updates-2026-08-18",
  THINKING_BINDING: "thinking-binding-controls-2026-08-01",
  THINKING_RESUMPTION: "thinking-resumption-2026-07-17",
  EXTENDED_CACHE_TTL: "extended-cache-ttl-2025-04-11",
  PROMPT_CACHING_EVICT: "prompt-caching-evict-2026-05-12",
  CACHE_DIAGNOSIS: "cache-diagnosis-2026-04-07",
  FAST_MODE: "fast-mode-2026-02-01",
  AFK_MODE: "afk-mode-2026-01-31",
});

const ANTHROPIC_BETA_BASE = [
  ANTHROPIC_BETA.CLAUDE_CODE,
  ANTHROPIC_BETA.OAUTH,
  ANTHROPIC_BETA.INTERLEAVED_THINKING,
  ANTHROPIC_BETA.CONTEXT_MANAGEMENT,
  ANTHROPIC_BETA.PROMPT_CACHING_SCOPE,
  ANTHROPIC_BETA.STRUCTURED_OUTPUTS,
  ANTHROPIC_BETA.FAST_MODE,
  ANTHROPIC_BETA.REDACT_THINKING,
  ANTHROPIC_BETA.TOKEN_EFFICIENT_TOOLS,
];
const ANTHROPIC_BETA_HEAVY_AGENT = [ANTHROPIC_BETA.ADVANCED_TOOL_USE, ANTHROPIC_BETA.EFFORT];

export function wantsThinkingSummaries(body) {
  return body?.thinking?.display === "summarized";
}

export function splitBetaFlags(value) {
  return (typeof value === "string" ? value : "")
    .split(",")
    .map((flag) => flag.trim())
    .filter(Boolean);
}

export function selectAnthropicBeta(model = "", body = null) {
  const flags = ANTHROPIC_BETA_BASE.filter((flag) => flag !== ANTHROPIC_BETA.REDACT_THINKING || !wantsThinkingSummaries(body));
  if (/^claude-(opus|sonnet)/.test(model)) flags.push(...ANTHROPIC_BETA_HEAVY_AGENT);
  return flags.join(",");
}

export function mergeAnthropicBeta(...values) {
  return [...new Set(values.flatMap(splitBetaFlags))].join(",");
}

// Shared baseUrls
export const KIMI_CODING_BASE_URL = "https://api.kimi.com/coding/v1/messages";

// Default base for dynamic compat providers (openai-compatible-* / anthropic-compatible-*) when user gives no baseUrl
export const OPENAI_COMPAT_BASE = "https://api.openai.com/v1";
export const ANTHROPIC_COMPAT_BASE = "https://api.anthropic.com/v1";

// Official Antigravity Hub Desktop fingerprint captured from macOS arm64.
// Keep this static even when 9router runs on Linux: the provider profile is
// intentionally matching the Hub client, not the server host.
export { ANTIGRAVITY_IDE_VERSION };
export const ANTIGRAVITY_IDE_BASE_URL = "https://daily-cloudcode-pa.googleapis.com";
export const ANTIGRAVITY_IDE_USER_AGENT = buildAntigravityUserAgent(ANTIGRAVITY_IDE_VERSION);

// Antigravity OAuth client credentials (public CLI client — duplicated in usage.js + src/lib/oauth)
export const ANTIGRAVITY_OAUTH_CLIENT = {
  clientId: "1071006060591-tmhssin2h21lcre235vtolojh4g403ep.apps.googleusercontent.com",
  clientSecret: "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"
};

// Gemini (Google) OAuth client credentials (public CLI client — shared by gemini, gemini-cli, src/lib/oauth)
export const GOOGLE_OAUTH_CLIENT = {
  clientId: "681255809395-oo8ft2oprdrnp9e3aqf6av3hmdib135j.apps.googleusercontent.com",
  clientSecret: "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"
};

export const OPENCODE_CONSOLE_OAUTH = {
  clientId: "opencode-cli",
  server: "https://opencode.ai/console",
  deviceCodeUrl: "https://opencode.ai/console/auth/device/code",
  tokenUrl: "https://opencode.ai/console/auth/device/token",
  refreshUrl: "https://opencode.ai/console/auth/device/token",
  refresh: { encoding: "json" },
  refreshLeadMs: 5 * 60 * 1000,
  userAgent: "opencode/1.18.31"
};
