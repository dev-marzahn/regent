// Per-connection proxy scope.
//
// Upstream calls get their connection's proxy passed explicitly to
// proxyAwareFetch. Everything else a connection triggers (OAuth token refresh,
// quota/usage lookups, model lists, connection tests, non-chat upstream calls)
// used to call the global fetch, which only knows the global outbound proxy,
// so those requests left over the direct IP even when the connection was set
// to use a proxy.
//
// runWithProxyOptions() makes a connection's proxy options the default for
// every fetch started inside `fn`: proxyAwareFetch called without options and
// the patched global fetch both pick it up. Explicit proxyOptions still win,
// and a caller's own dispatcher is never replaced.
//
// Keep scopes narrow. Anything started inside one inherits it, including
// fire-and-forget work, timers and lazily shared promises. App-level side
// effects (usage rows, budgets, notifications) must run outside: use
// runOutsideProxyScope, or runCoreInProxyScope, which runs a handler's
// callbacks outside the scope.
import { AsyncLocalStorage } from "node:async_hooks";
import { runWithoutLeakingSecrets } from "./logWithoutSecrets.js";

// One store per process: Next can bundle this module more than once, and the
// copy that runs the scope must be the one the patched global fetch reads.
const STORE_KEY = Symbol.for("regent.proxyScope");
const store = globalThis[STORE_KEY] || (globalThis[STORE_KEY] = new AsyncLocalStorage());

/** Error code of a request refused because the connection's proxy failed. */
export const PROXY_UNAVAILABLE = "PROXY_UNAVAILABLE";

/** providerSpecificData keys getProviderCredentials fills with the resolved proxy. */
export const RESOLVED_PROXY_KEYS = [
  "connectionProxyEnabled",
  "connectionProxyUrl",
  "connectionNoProxy",
  "connectionProxyPoolId",
  "vercelRelayUrl",
  "strictProxy",
];

/**
 * Run `fn` with `proxyOptions` as the default proxy for fetches it starts.
 * With no options, `fn` runs in whatever scope is already active.
 */
export function runWithProxyOptions(proxyOptions, fn) {
  if (!proxyOptions) return fn();
  return store.run(proxyOptions, fn);
}

/** Run `fn` outside any proxy scope (app-level side effects). */
export function runOutsideProxyScope(fn) {
  return store.exit(fn);
}

/** The proxy options of the active scope, or null outside one. */
export function getScopedProxyOptions() {
  return store.getStore() || null;
}

/**
 * proxyAwareFetch options from a resolveConnectionProxyConfig() result, with
 * the same fields and strict semantics as the upstream request path: a strict
 * pool fails instead of going direct, a non-strict proxy falls back.
 */
export function proxyOptionsFromConfig(cfg) {
  return {
    connectionProxyEnabled: cfg?.connectionProxyEnabled === true,
    connectionProxyUrl: cfg?.connectionProxyUrl || "",
    connectionNoProxy: cfg?.connectionNoProxy || "",
    vercelRelayUrl: cfg?.vercelRelayUrl || "",
    proxyPoolId: cfg?.proxyPoolId || null,
    strictProxy: cfg?.strictProxy === true,
  };
}

/**
 * proxyAwareFetch options from credentials whose providerSpecificData already
 * holds the resolved proxy (getProviderCredentials writes it there). TLS
 * impersonation is left out: it is an upstream-call setting, not routing.
 */
export function proxyOptionsFromCredentials(credentials) {
  const psd = credentials?.providerSpecificData || {};
  return proxyOptionsFromConfig({ ...psd, proxyPoolId: psd.connectionProxyPoolId });
}

/**
 * Proxy options for a token refresh. A non-strict proxy may still fall back to
 * a direct connection, but only when the proxy failed before the request could
 * have been sent: replaying a refresh whose rotated token was already spent
 * revokes the whole token family.
 */
export function refreshProxyOptions(proxyOptions, onProxyUnavailable = null) {
  // No explicit options: refresh through the active scope (e.g. a handler
  // core's), but still connect-only, so no call site can replay a refresh.
  const base = proxyOptions || getScopedProxyOptions();
  return {
    ...base,
    tlsImpersonation: null,
    directFallback: "connect-only",
    forceFreshSocket: true,
    ...(onProxyUnavailable ? { onProxyUnavailable } : {}),
  };
}

const BROKEN_REFRESH_PAUSE_MS = 10_000;
const LONGEST_REQUEST_MS = 24 * 60 * 60 * 1000;
const BROKEN_REFRESHES_KEY = Symbol.for("regent.brokenRefreshes");
const brokenRefreshes = (globalThis[BROKEN_REFRESHES_KEY] ||= {
  brokenAt: new Map(),
  requestStart: new AsyncLocalStorage(),
});

export function asOneRequest(handle) {
  return (...args) => brokenRefreshes.requestStart.run(Date.now(), handle, ...args);
}

function rememberBrokenRefresh(refreshToken) {
  const { brokenAt } = brokenRefreshes;
  const now = Date.now();
  for (const [token, time] of brokenAt) {
    if (now - time > LONGEST_REQUEST_MS) brokenAt.delete(token);
  }
  brokenAt.set(refreshToken, now);
}

function isHeldBack(refreshToken) {
  const { brokenAt, requestStart } = brokenRefreshes;
  if (!brokenAt.has(refreshToken)) return false;
  const time = brokenAt.get(refreshToken);
  const brokeDuringThisRequest = time >= (requestStart.getStore() ?? Infinity);
  return brokeDuringThisRequest || Date.now() - time < BROKEN_REFRESH_PAUSE_MS;
}

function carriesToken({ url, headers, body }, token) {
  const sent = [url, ...new Headers(headers).values(), body].join("\n");
  const inJson = JSON.stringify(token).slice(1, -1);
  const inForm = new URLSearchParams({ token }).toString().slice("token=".length);
  return [token, inJson, inForm].some((encoded) => sent.includes(encoded));
}

export async function sendRefreshOnce(credentials, log, refreshOptions, refresh) {
  const { refreshToken } = credentials;
  if (!refreshToken) return runWithProxyOptions(refreshOptions, () => refresh(refreshOptions));

  if (isHeldBack(refreshToken)) {
    log?.warn?.(
      "TOKEN_REFRESH",
      "Refresh not sent: the connection broke after this refresh token was last sent",
    );
    return null;
  }
  const options = {
    ...refreshOptions,
    onBrokenAfterSending: (request) => {
      if (carriesToken(request, refreshToken)) rememberBrokenRefresh(refreshToken);
    },
  };
  return runWithProxyOptions(options, () => refresh(options));
}

/**
 * Run an executor's token refresh in the connection's proxy scope. Use this
 * instead of calling executor.refreshCredentials directly: overrides that call
 * the global fetch, or ignore proxyOptions, still leave through the proxy.
 * When the refresh fails because the proxy is unavailable, the proxy error is
 * thrown (code PROXY_UNAVAILABLE) so callers don't report an expired sign-in.
 */
export async function refreshCredentialsWithProxy(executor, credentials, log, proxyOptions = null) {
  let proxyError = null;
  const refreshOptions = refreshProxyOptions(proxyOptions, (err) => {
    proxyError ||= err;
  });
  const result = await sendRefreshOnce(credentials, log, refreshOptions, (options) =>
    runWithoutLeakingSecrets(log, [credentials, executor.config], (safeLog) =>
      executor.refreshCredentials(credentials, safeLog, options),
    ),
  );
  if (!result && proxyError) throw proxyError;
  return result;
}

/**
 * Run a handler core in the connection's proxy scope (from its credentials).
 * Function-valued arguments (onUsage, onRequestSuccess, onCredentialsRefreshed,
 * …) are app-level callbacks: they run outside the scope, so usage saving,
 * budgets and notifications never use the connection's proxy.
 */
export function runCoreInProxyScope(args, core) {
  const proxyOptions = proxyOptionsFromCredentials(args?.credentials);
  return runWithProxyOptions(proxyOptions, () => core(callbacksOutsideScope(args)));
}

function callbacksOutsideScope(args) {
  if (!args || typeof args !== "object") return args;
  const out = { ...args };
  for (const [key, value] of Object.entries(args)) {
    if (typeof value === "function") out[key] = (...a) => store.exit(() => value(...a));
  }
  return out;
}
