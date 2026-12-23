import { createHash, randomUUID } from "crypto";
import { withoutClaudeBillingHeader } from "@regent/providers";
import { CLAUDE_SYSTEM_PROMPT } from "../config/appConstants.js";
import { CLAUDE_CODE_ENTRYPOINT } from "../providers/shared.js";
import { PROVIDERS } from "../providers/index.js";
import { CLAUDE_BLOCK } from "../translator/schema/blocks.js";
import { getClaudeCliVersion } from "./claudeCliVersion.js";
import { proxyAwareFetch } from "./proxyFetch.js";
import { resolveSessionId } from "./sessionManager.js";

const ACCOUNT_IDENTITY_TTL_MS = 12 * 60 * 60 * 1000;
const ACCOUNT_IDENTITY_RETRY_MS = 5 * 60 * 1000;
const ACCOUNT_IDENTITY_TIMEOUT_MS = 5000;
const CLAUDE_IDENTITY_MARKERS = ["You are Claude Code", "Claude Agent SDK"];
const OAUTH_TOKEN_MARKER = "sk-ant-oat";

export const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const accountIdentityCache = new Map();

export function deriveUuid(seed) {
  const h = createHash("sha256").update(seed).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-${((parseInt(h[16], 16) & 0x3) | 0x8).toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export function isClaudeOAuthToken(credentials) {
  return (credentials?.accessToken || credentials?.apiKey || "").includes(OAUTH_TOKEN_MARKER);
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

export function needsClaudeIdentity(provider, configFormat, credentials) {
  if (configFormat !== "claude" || !isClaudeOAuthToken(credentials)) return false;
  if (provider === "claude") return true;
  if (!provider?.startsWith?.("anthropic-compatible-")) return false;
  const baseUrl =
    credentials?.runtimeTransport?.baseUrl || credentials?.providerSpecificData?.baseUrl || "";
  return isOfficialAnthropicBase(baseUrl);
}

const reconnectEpochOf = (credentials) => credentials?.providerSpecificData?.reconnectEpoch ?? null;

function cachedIdentity(credentials) {
  const entry = accountIdentityCache.get(credentials?.connectionId);
  return entry && entry.epoch === reconnectEpochOf(credentials) ? entry : undefined;
}

async function fetchClaudeAccountUuid(accessToken, proxyOptions) {
  const profileUrl = PROVIDERS.claude?.usage?.profileUrl;
  if (!profileUrl) return null;
  const response = await proxyAwareFetch(
    profileUrl,
    {
      method: "GET",
      headers: {
        Authorization: `Bearer ${accessToken}`,
        Accept: "application/json",
        "anthropic-beta": "oauth-2025-04-20",
        "anthropic-version": "2023-06-01",
        "User-Agent": `claude-cli/${getClaudeCliVersion()} (external, ${CLAUDE_CODE_ENTRYPOINT})`,
      },
      signal: AbortSignal.timeout(ACCOUNT_IDENTITY_TIMEOUT_MS),
    },
    proxyOptions,
  );
  if (!response.ok) return null;
  const profile = await response.json().catch(() => null);
  const uuid = profile?.account?.uuid;
  return typeof uuid === "string" && /^[0-9a-f-]{36}$/i.test(uuid) ? uuid : null;
}

export async function ensureClaudeAccountIdentity(credentials, proxyOptions = null, log = null) {
  const connectionId = credentials?.connectionId;
  const accessToken = credentials?.accessToken;
  if (!connectionId || !accessToken?.includes?.(OAUTH_TOKEN_MARKER)) return;

  const now = Date.now();
  const epoch = reconnectEpochOf(credentials);
  const cached = cachedIdentity(credentials);
  if (cached?.pending) return cached.pending;
  if (cached?.uuid && now - cached.fetchedAt < ACCOUNT_IDENTITY_TTL_MS) return;
  if (cached && !cached.uuid && now - cached.fetchedAt < ACCOUNT_IDENTITY_RETRY_MS) return;

  const pending = fetchClaudeAccountUuid(accessToken, proxyOptions)
    .catch((error) => {
      log?.warn?.("CLAUDE", `account identity lookup failed: ${error?.message || error}`);
      return null;
    })
    .then((uuid) => {
      accountIdentityCache.set(connectionId, {
        uuid: uuid || cached?.uuid || null,
        fetchedAt: Date.now(),
        epoch,
      });
    });
  accountIdentityCache.set(connectionId, { ...cached, pending, epoch });
  return pending;
}

function connectionIdentity(credentials) {
  const seed =
    credentials?.connectionId || credentials?.refreshToken || credentials?.accessToken || "";
  const deviceId = createHash("sha256").update(`claude-device:${seed}`).digest("hex");
  const accountUuid = cachedIdentity(credentials)?.uuid || deriveUuid(`claude-account:${seed}`);
  return { deviceId, accountUuid };
}

function parseUserIdObject(userId) {
  if (typeof userId !== "string" || userId[0] !== "{") return {};
  try {
    const parsed = JSON.parse(userId);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

export function extractClaudeSessionIdFromUserId(userId) {
  if (typeof userId !== "string" || !userId) return null;
  if (userId[0] === "{") {
    try {
      const sid = JSON.parse(userId)?.session_id;
      return typeof sid === "string" && sid ? sid.replace(/^claude:/i, "").trim() || null : null;
    } catch {
      return null;
    }
  }
  const clean = userId.replace(/^claude:/i, "").trim();
  return clean || null;
}

export function rebuildClaudeUserId(body, credentials) {
  const { deviceId, accountUuid } = connectionIdentity(credentials);
  const existing = parseUserIdObject(body.metadata?.user_id);
  const clientSession = extractClaudeSessionIdFromUserId(body.metadata?.user_id);
  const resolved = UUID_PATTERN.test(clientSession || "")
    ? clientSession
    : resolveSessionId({
        headers: credentials?.rawHeaders,
        body,
        connectionId: credentials?.connectionId,
        scope: "claude",
      });
  const sessionId = UUID_PATTERN.test(resolved || "")
    ? resolved
    : deriveUuid(`claude-session:${resolved || randomUUID()}`);
  const identity = { device_id: deviceId, account_uuid: accountUuid, session_id: sessionId };
  if (
    typeof existing.parent_session_id === "string" &&
    UUID_PATTERN.test(existing.parent_session_id)
  ) {
    identity.parent_session_id = existing.parent_session_id;
  }
  return { ...body, metadata: { ...body.metadata, user_id: JSON.stringify(identity) } };
}

function systemHasClaudeIdentity(system) {
  const texts =
    typeof system === "string"
      ? [system]
      : Array.isArray(system)
        ? system.map((block) => block?.text)
        : [];
  return texts.some(
    (text) =>
      typeof text === "string" && CLAUDE_IDENTITY_MARKERS.some((marker) => text.includes(marker)),
  );
}

export function ensureClaudeIdentityPrompt(body) {
  if (systemHasClaudeIdentity(withoutClaudeBillingHeader(body).system)) return body;
  const identity = { type: CLAUDE_BLOCK.TEXT, text: CLAUDE_SYSTEM_PROMPT };
  if (Array.isArray(body.system)) return { ...body, system: [identity, ...body.system] };
  if (typeof body.system === "string" && body.system.trim()) {
    return { ...body, system: [identity, { type: CLAUDE_BLOCK.TEXT, text: body.system }] };
  }
  return { ...body, system: [identity] };
}
