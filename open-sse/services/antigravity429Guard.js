import crypto from "crypto";

export const ANTIGRAVITY_429_ATTEMPTS_DEFAULT = 2;
const ANTIGRAVITY_429_ATTEMPTS_MAX = 12;
export const REFUSAL_BLOCK_BASE_MS = 2 * 60 * 1000;
export const REFUSAL_BLOCK_MAX_MS = 30 * 60 * 1000;
const REFUSAL_STRIKE_WINDOW_MS = 60 * 60 * 1000;
const REFUSAL_MEMORY_MAX_ENTRIES = 500;

export const ANTIGRAVITY_REFUSAL_REPLAY_MARKER = "Regent is not resending it to Antigravity";

export function getAntigravity429AttemptBudget(env = process.env) {
  const raw = Number.parseInt(String(env.ANTIGRAVITY_MAX_429_ATTEMPTS ?? ""), 10);
  if (!Number.isFinite(raw) || raw < 1) return ANTIGRAVITY_429_ATTEMPTS_DEFAULT;
  return Math.min(raw, ANTIGRAVITY_429_ATTEMPTS_MAX);
}

const requestBudgets = new WeakMap();

export function getAntigravity429RequestBudget(body) {
  if (!body || typeof body !== "object") {
    return { max: getAntigravity429AttemptBudget(), count: 0 };
  }
  let budget = requestBudgets.get(body);
  if (!budget) {
    budget = { max: getAntigravity429AttemptBudget(), count: 0 };
    requestBudgets.set(body, budget);
  }
  return budget;
}

const refusals = new Map();

export function fingerprintAntigravityRequest(accountId, envelope) {
  if (!envelope || typeof envelope !== "object") return null;
  const request = envelope.request && typeof envelope.request === "object" ? envelope.request : {};
  const material = JSON.stringify([
    accountId || null,
    envelope.model ?? null,
    request.systemInstruction ?? null,
    request.contents ?? null,
    request.tools ?? null,
    request.toolConfig ?? null,
    request.generationConfig ?? null
  ]);
  return crypto.createHash("sha256").update(material).digest("hex");
}

function pruneRefusals(now) {
  for (const [key, entry] of refusals) {
    if (entry.blockedUntil + REFUSAL_STRIKE_WINDOW_MS < now) refusals.delete(key);
  }
  while (refusals.size > REFUSAL_MEMORY_MAX_ENTRIES) {
    const oldestKey = refusals.keys().next().value;
    if (oldestKey === undefined) break;
    refusals.delete(oldestKey);
  }
}

export function rememberAntigravity429Refusal(key, upstreamHintMs, now = Date.now()) {
  if (!key) return null;
  const previous = refusals.get(key);
  const strikes = previous && previous.blockedUntil + REFUSAL_STRIKE_WINDOW_MS >= now
    ? previous.strikes + 1
    : 1;
  const blockMs = typeof upstreamHintMs === "number" && Number.isFinite(upstreamHintMs) && upstreamHintMs > 0
    ? Math.min(upstreamHintMs, REFUSAL_BLOCK_MAX_MS)
    : Math.min(REFUSAL_BLOCK_BASE_MS * 2 ** (strikes - 1), REFUSAL_BLOCK_MAX_MS);
  refusals.delete(key);
  refusals.set(key, { blockedUntil: now + blockMs, strikes });
  pruneRefusals(now);
  return { blockMs, strikes };
}

export function getActiveAntigravityRefusal(key, now = Date.now()) {
  if (!key) return null;
  const entry = refusals.get(key);
  if (!entry || entry.blockedUntil <= now) return null;
  return { remainingMs: entry.blockedUntil - now, strikes: entry.strikes };
}

export function buildAntigravityRefusalReplayResponse(refusal) {
  const seconds = Math.max(1, Math.ceil(refusal.remainingMs / 1000));
  const message = `Antigravity refused this exact request with 429 RESOURCE_EXHAUSTED and ${ANTIGRAVITY_REFUSAL_REPLAY_MARKER} `
    + `for another ${seconds}s (repeat ${refusal.strikes}), to avoid hammering the upstream. If the account still has quota, `
    + `the upstream is refusing the request content itself (for example a third-party agent identity in the system prompt); `
    + `change the request or use another provider.`;
  return new Response(JSON.stringify({ error: { code: 429, message, status: "RESOURCE_EXHAUSTED" } }), {
    status: 429,
    headers: { "Content-Type": "application/json", "Retry-After": String(seconds) }
  });
}

export function isAntigravityRefusalReplay(status, errorMessage) {
  return status === 429 && typeof errorMessage === "string" && errorMessage.includes(ANTIGRAVITY_REFUSAL_REPLAY_MARKER);
}

export function resetAntigravity429GuardForTests() {
  refusals.clear();
}
