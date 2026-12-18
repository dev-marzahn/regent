import { TRANSIENT_COOLDOWN_MS } from "../config/errorConfig.js";
import { headerValue } from "./claudeHeaders.js";

const MAX_CLAUDE_RATE_LIMIT_WINDOW_MS = 7 * 24 * 60 * 60 * 1000 + 60 * 60 * 1000;
const TRANSPORT_ERROR_PATTERN =
  /ECONNRESET|EPIPE|UND_ERR_SOCKET|UND_ERR_CONNECT_TIMEOUT|ETIMEDOUT|socket hang up|other side closed|did not send response headers/i;

const unifiedHeader = (headers, suffix) =>
  headerValue(headers, `anthropic-ratelimit-unified-${suffix}`).trim().toLowerCase();

const isSharedWindowAllowed = (status) => status === "allowed" || status === "allowed_warning";

export function isUnifiedRateLimitRejection(headers) {
  const status = unifiedHeader(headers, "status");
  const status5h = unifiedHeader(headers, "5h-status");
  const status7d = unifiedHeader(headers, "7d-status");
  if (status5h === "rejected" || status7d === "rejected") return true;
  if (status !== "rejected") return false;

  const overageRejected =
    unifiedHeader(headers, "7d_oi-status") === "rejected" ||
    unifiedHeader(headers, "overage-status") === "rejected" ||
    unifiedHeader(headers, "overage-disabled-reason") !== "" ||
    unifiedHeader(headers, "representative-claim").includes("overage");
  return !(overageRejected && isSharedWindowAllowed(status5h) && isSharedWindowAllowed(status7d));
}

function parseResetValue(raw) {
  const value = String(raw || "").trim();
  if (!value) return null;
  if (/^\d+(\.\d+)?$/.test(value)) {
    const numeric = Number(value);
    return numeric < 1_000_000_000 ? Date.now() + numeric * 1000 : numeric * 1000;
  }
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function rejectedWindowResets(headers) {
  const windows = [
    ["5h-status", "5h-reset"],
    ["7d-status", "7d-reset"],
    ["7d_oi-status", "7d_oi-reset"],
  ];
  return windows
    .filter(([status]) => unifiedHeader(headers, status) === "rejected")
    .map(([, reset]) => headerValue(headers, `anthropic-ratelimit-unified-${reset}`));
}

export function parseClaudeResetMs(headers) {
  if (!isUnifiedRateLimitRejection(headers)) return null;
  const now = Date.now();
  const candidates = [
    headerValue(headers, "retry-after"),
    ...rejectedWindowResets(headers),
    headerValue(headers, "anthropic-ratelimit-unified-reset"),
  ]
    .map(parseResetValue)
    .filter((value) => value && value > now);

  if (candidates.length === 0) return null;
  return Math.min(Math.max(...candidates), now + MAX_CLAUDE_RATE_LIMIT_WINDOW_MS);
}

function isEntitlementRejection(lowerText) {
  return (
    lowerText.includes("fast request rejected") ||
    (lowerText.includes("fast") &&
      (lowerText.includes("usage credits") || lowerText.includes("credits are required")))
  );
}

export function classifyClaudeError(status, errorText, headers) {
  const text = typeof errorText === "string" ? errorText : JSON.stringify(errorText || "");

  if (status === 502 && TRANSPORT_ERROR_PATTERN.test(text)) {
    return { requestScoped: true, errorScope: "transport" };
  }
  if (status !== 429) return null;

  if (isUnifiedRateLimitRejection(headers)) {
    const resetsAtMs = parseClaudeResetMs(headers);
    return {
      requestScoped: false,
      resetsAtMs,
      cooldownMs: resetsAtMs ? Math.max(resetsAtMs - Date.now(), 1000) : TRANSIENT_COOLDOWN_MS,
      errorScope: "quota",
    };
  }

  return {
    requestScoped: true,
    errorScope: isEntitlementRejection(text.toLowerCase()) ? "entitlement" : "model",
  };
}
