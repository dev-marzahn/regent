import zlib from "zlib";
import { httpStatusOfRpcCode } from "../config/rpcStatus.js";
import { HTTP_STATUS } from "../config/runtimeConfig.js";
import { isDpopPrivateJwk, randomJti, signDpopProof } from "./dpop.js";
import { proxyAwareFetch } from "./proxyFetch.js";

export const CURSOR_SESSION_REFRESH_PREFIX = "session_rt_";
export const CURSOR_TOKEN_URL = "https://api2.cursor.sh/oauth/token";
const REFRESH_LEAD_MS = 60 * 1000;

export function isEncryptedCursorSecret(value) {
  return typeof value === "string" && value.startsWith("cursor-safe-storage:v1:");
}

function cursorAccessTokenExpiresAtMs(token) {
  const parts = typeof token === "string" ? token.split(".") : [];
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    return typeof payload.exp === "number" ? payload.exp * 1000 : null;
  } catch {
    return null;
  }
}

export function cursorSessionNeedsRefresh(credentials, nowMs = Date.now()) {
  const refreshToken = credentials?.refreshToken;
  const dpopJwk = credentials?.providerSpecificData?.dpopJwk;
  if (!refreshToken?.startsWith(CURSOR_SESSION_REFRESH_PREFIX) || !isDpopPrivateJwk(dpopJwk)) return false;
  const exp = cursorAccessTokenExpiresAtMs(credentials?.accessToken) ?? Date.parse(credentials?.expiresAt);
  return Number.isFinite(exp) && exp - nowMs <= REFRESH_LEAD_MS;
}

export async function refreshCursorSession({ refreshToken, dpopJwk, fetchImpl = fetch, proxyOptions = null, nowMs = Date.now() } = {}) {
  if (!refreshToken?.startsWith(CURSOR_SESSION_REFRESH_PREFIX)) return null;
  if (!isDpopPrivateJwk(dpopJwk)) return { error: "cursor_dpop_key_missing" };
  const proof = await signDpopProof({ key: dpopJwk, url: CURSOR_TOKEN_URL, jti: randomJti(), iat: Math.floor(nowMs / 1000) });
  const send = proxyOptions ? (url, init) => proxyAwareFetch(url, init, proxyOptions) : fetchImpl;
  const response = await send(CURSOR_TOKEN_URL, {
    method: "POST",
    redirect: "error",
    headers: { "content-type": "application/json", DPoP: proof },
    body: JSON.stringify({ grant_type: "refresh_token", refresh_token: refreshToken }),
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok || typeof body.access_token !== "string" || !body.access_token) {
    return { error: "cursor_refresh_failed", status: response.status };
  }
  const expiresAtMs = cursorAccessTokenExpiresAtMs(body.access_token);
  const expiresIn = typeof body.expires_in === "number"
    ? body.expires_in
    : (expiresAtMs ? Math.max(1, Math.floor((expiresAtMs - nowMs) / 1000)) : 3600);
  return {
    accessToken: body.access_token,
    refreshToken: typeof body.refresh_token === "string" && body.refresh_token ? body.refresh_token : refreshToken,
    expiresIn,
    tokenType: body.token_type || "DPoP",
  };
}

export function cursorConnectTrailerError(payload) {
  if (!payload || payload.length === 0) return null;
  let buf = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  if (buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b) {
    try { buf = zlib.gunzipSync(buf); } catch { return null; }
  }
  const text = buf.toString("utf8").trim();
  if (!text.startsWith("{")) return null;
  let parsed;
  try { parsed = JSON.parse(text); } catch { return null; }
  const err = parsed?.error;
  if (!err || typeof err !== "object") return null;
  const debug = err.details?.[0]?.debug || {};
  const code = debug.error || err.code || "";
  const detail = debug.details?.detail || debug.details?.title || err.message;
  const message = [code, detail].filter((part) => part && part !== "Error").join(": ") || code;
  if (!message) return null;
  const status = code === "ERROR_NOT_LOGGED_IN" ? HTTP_STATUS.UNAUTHORIZED : httpStatusOfRpcCode(err.code);
  return { message, status: status ?? HTTP_STATUS.BAD_GATEWAY };
}
