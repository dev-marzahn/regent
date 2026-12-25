import { NextResponse } from "next/server";
import { isSameOriginRequest } from "@/lib/auth/sameOrigin.js";
import { DEMO_CONNECTION_PREFIX, DEMO_KEY_PREFIX, DEMO_NODE_ID } from "./seed.js";
import {
  buildCannedAuthStatusResponse,
  buildCannedLlmResponse,
  buildCannedModelsResponse,
  buildCannedQuotaResponse,
  buildCannedTunnelStatusResponse,
  buildCannedUpdatesResponse,
  isCannedLlmPath,
  isCannedModelsListPath,
} from "./canned.js";

export const DEMO_READ_ONLY_ERROR = "Demo mode is read-only; this action is disabled.";
export const DEMO_OUTBOUND_DISABLED_ERROR =
  "Disabled in demo mode; no outbound provider calls are made.";

const CORS_PREFLIGHT_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Allow-Headers": "*",
};

const ALLOWED_READ_EXACT = new Set([
  "/api/health",
  "/api/init",
  "/api/locale",
  "/api/providers",
  "/api/providers/client",
  "/api/providers/stream",
  "/api/provider-nodes",
  "/api/keys",
  "/api/combos",
  "/api/combos/presets",
  "/api/combos/readiness",
  "/api/settings",
  "/api/settings/require-login",
  "/api/settings/notifications",
  "/api/settings/request-pipelines/stats",
  "/api/usage/stats",
  "/api/usage/history",
  "/api/usage/chart",
  "/api/usage/breakdown",
  "/api/usage/logs",
  "/api/usage/providers",
  "/api/usage/request-details",
  "/api/usage/request-logs",
  "/api/usage/stream",
  "/api/budgets",
  "/api/pricing",
  "/api/pricing/plans",
  "/api/proxy-pools",
  "/api/models",
  "/api/models/alias",
  "/api/models/availability",
  "/api/models/custom",
  "/api/models/disabled",
  "/api/dashboard/chat/keys",
  "/api/dashboard/chat/models",
  "/api/tags",
  "/api/translator/console-logs",
  "/api/translator/console-logs/stream",
  "/api/customer/usage",
]);

function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const CONN_PREFIX_RE = escapeRegExp(DEMO_CONNECTION_PREFIX);
const KEY_PREFIX_RE = escapeRegExp(DEMO_KEY_PREFIX);
const NODE_ID_RE = escapeRegExp(DEMO_NODE_ID);

const ALLOWED_READ_PATTERNS = [
  new RegExp(`^/api/providers/${CONN_PREFIX_RE}[^/]+$`),
  new RegExp(`^/api/provider-nodes/${NODE_ID_RE}$`),
  new RegExp(`^/api/keys/${KEY_PREFIX_RE}[^/]+$`),
  /^\/api\/combos\/[^/]+$/,
  /^\/api\/budgets\/[^/]+$/,
  /^\/api\/pricing\/plans\/[^/]+$/,
  /^\/api\/proxy-pools\/[^/]+$/,
  /^\/api\/usage\/request-details\/[^/]+$/,
  /^\/api\/usage\/traces\/[^/]+$/,
];

const DEMO_QUOTA_PATH_RE = new RegExp(`^/api/usage/(${CONN_PREFIX_RE}[^/]+)$`);
const DEMO_PROVIDER_MODELS_RE = new RegExp(`^/api/providers/${CONN_PREFIX_RE}[^/]+/models$`);

function matchesPrefix(pathname, prefix) {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function refuseWith(message) {
  return {
    refusal: NextResponse.json({ error: message, code: "DEMO_READ_ONLY" }, { status: 403 }),
  };
}

function answerWith(answer) {
  return { refusal: null, answer };
}

function isAllowedApiReadPath(pathname) {
  return (
    ALLOWED_READ_EXACT.has(pathname) ||
    ALLOWED_READ_PATTERNS.some((pattern) => pattern.test(pathname))
  );
}

function readAnswer(pathname) {
  if (isAllowedApiReadPath(pathname)) return () => NextResponse.next();
  if (pathname === "/api/auth/status") {
    return () => NextResponse.json(buildCannedAuthStatusResponse());
  }
  if (pathname === "/api/tunnel/status") {
    return () => NextResponse.json(buildCannedTunnelStatusResponse());
  }
  if (pathname === "/api/settings/updates") {
    return () => NextResponse.json(buildCannedUpdatesResponse());
  }

  const quotaMatch = DEMO_QUOTA_PATH_RE.exec(pathname);
  if (quotaMatch) return () => NextResponse.json(buildCannedQuotaResponse(quotaMatch[1]));

  if (DEMO_PROVIDER_MODELS_RE.test(pathname) || pathname === "/api/providers/kilo/free-models") {
    return () => NextResponse.json({ models: [] });
  }
  if (matchesPrefix(pathname, "/api/media-providers/tts")) {
    return () => NextResponse.json({ voices: [], models: [] });
  }
  return null;
}

function methodOf(request) {
  return String(request.method || "GET").toUpperCase();
}

function isPlaygroundChat(method, pathname) {
  return method === "POST" && pathname === "/api/dashboard/chat/completions";
}

function isDemoApiPath(pathname) {
  return pathname.startsWith("/api/") || pathname.startsWith("/v0/");
}

export function decideDemoLlmRequest(request) {
  const { pathname } = request.nextUrl;
  const method = methodOf(request);
  const isLlmPath = isCannedLlmPath(pathname);
  const isModelsList = isCannedModelsListPath(pathname);

  if (method === "OPTIONS" && (isLlmPath || isModelsList)) {
    return answerWith(() => new Response(null, { status: 204, headers: CORS_PREFLIGHT_HEADERS }));
  }
  if (method === "POST" && isLlmPath) return answerWith(() => buildCannedLlmResponse(request));
  if ((method === "GET" || method === "HEAD") && isModelsList) {
    return answerWith(() => buildCannedModelsResponse(pathname));
  }
  return refuseWith(DEMO_OUTBOUND_DISABLED_ERROR);
}

function decideDemoApiRequest(method, pathname) {
  const answer = readAnswer(pathname);
  if (answer && method === "OPTIONS") {
    return answerWith(() => new Response(null, { status: 204 }));
  }
  if (answer && (method === "GET" || method === "HEAD")) return answerWith(answer);
  return refuseWith(DEMO_READ_ONLY_ERROR);
}

export function decideDemoRequest(request) {
  const { pathname } = request.nextUrl;
  const method = methodOf(request);

  if (isPlaygroundChat(method, pathname)) {
    return isSameOriginRequest(request)
      ? answerWith(() => buildCannedLlmResponse(request))
      : refuseWith("Cross-origin Playground requests are not allowed.");
  }
  if (isDemoApiPath(pathname)) return decideDemoApiRequest(method, pathname);
  if (pathname === "/") {
    return answerWith(() => NextResponse.redirect(new URL("/dashboard", request.url)));
  }
  return answerWith(() => NextResponse.next());
}
