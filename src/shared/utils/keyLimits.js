import { KEY_LIMIT_TYPES, KEY_LIMIT_RESETS, KEY_LIMIT_MAX } from "@/shared/constants/apiKeys.js";

const TYPE_VALUES = KEY_LIMIT_TYPES.map((t) => t.value);
const RESET_VALUES = KEY_LIMIT_RESETS.map((r) => r.value);

export function limitPeriodBounds(reset, now = new Date()) {
  const y = now.getUTCFullYear(), m = now.getUTCMonth(), d = now.getUTCDate();
  if (reset === "daily") return { start: new Date(Date.UTC(y, m, d)), end: new Date(Date.UTC(y, m, d + 1)) };
  if (reset === "weekly") {
    const monday = d - ((now.getUTCDay() + 6) % 7);
    return { start: new Date(Date.UTC(y, m, monday)), end: new Date(Date.UTC(y, m, monday + 7)) };
  }
  if (reset === "monthly") return { start: new Date(Date.UTC(y, m, 1)), end: new Date(Date.UTC(y, m + 1, 1)) };
  return { start: null, end: null };
}

export function isKeyExpired(key, now = new Date()) {
  return !!key?.expiresAt && new Date(key.expiresAt) <= now;
}

export function keyRefusalBody(type, code, message) {
  return { type: "error", error: { type, code, message } };
}

export const KEY_EXPIRED_REFUSAL = Object.freeze({
  status: 401,
  headers: Object.freeze({ "x-should-retry": "false" }),
  body: keyRefusalBody("authentication_error", "key_expired", "This API key has expired."),
});

export function usageForLimit(limit, usage) {
  if (!limit) return 0;
  return limit.type === "tokens" ? usage?.tokens || 0 : usage?.spend || 0;
}

export function keyLimitStatus(key, usage, now = new Date()) {
  const limit = key?.limit || null;
  if (!limit && !key?.expiresAt) return null;
  const expired = isKeyExpired(key, now);
  if (!limit) return { expired, expiresAt: key.expiresAt, limit: null };
  const used = usageForLimit(limit, usage);
  const { end } = limitPeriodBounds(limit.reset, now);
  return {
    expired,
    expiresAt: key.expiresAt || null,
    limit,
    used,
    ratio: used / limit.value,
    blocked: used >= limit.value,
    resetsAt: end ? end.toISOString() : null,
  };
}

export function formatLimitAmount(type, n, { unit = true } = {}) {
  const value = Number(n) || 0;
  if (type === "tokens") {
    const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(value);
    return unit ? `${compact} tokens` : compact;
  }
  return new Intl.NumberFormat("en-US", { style: "currency", currency: "USD", maximumFractionDigits: 2 }).format(value);
}

function parseLimit(input) {
  if (input === null) return { ok: true, value: null };
  if (typeof input !== "object") return { ok: false, error: "limit must be an object or null" };
  const { type, value, reset } = input;
  if (!TYPE_VALUES.includes(type)) return { ok: false, error: `limit.type must be one of: ${TYPE_VALUES.join(", ")}` };
  if (!RESET_VALUES.includes(reset)) return { ok: false, error: `limit.reset must be one of: ${RESET_VALUES.join(", ")}` };
  const n = typeof value === "string" ? Number(value) : value;
  const max = KEY_LIMIT_MAX[type];
  if (!Number.isFinite(n) || n <= 0 || n > max) return { ok: false, error: `Limit must be greater than 0 and at most ${max}` };
  if (type === "tokens" && !Number.isInteger(n)) return { ok: false, error: "Token limit must be a whole number" };
  return { ok: true, value: { type, value: n, reset } };
}

export function validateKeyLimitInput(body) {
  const value = {};
  if (body?.limit !== undefined) {
    const parsed = parseLimit(body.limit);
    if (!parsed.ok) return parsed;
    value.limit = parsed.value;
  }
  if (body?.expiresAt !== undefined) {
    if (body.expiresAt === null || body.expiresAt === "") value.expiresAt = null;
    else {
      const date = new Date(body.expiresAt);
      if (typeof body.expiresAt !== "string" || Number.isNaN(date.getTime())) {
        return { ok: false, error: "expiresAt must be a valid date" };
      }
      value.expiresAt = date.toISOString();
    }
  }
  return { ok: true, value };
}
