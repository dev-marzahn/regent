// Ensure proxyFetch is loaded to patch globalThis.fetch
import "open-sse/index.js";

import { getProviderConnectionById } from "@/lib/localDb";
import { getUsageForProvider } from "open-sse/services/usage.js";
import { refreshAndUpdateCredentials } from "@/lib/connectionCredentials.js";
import { resolveConnectionProxyConfig } from "@/lib/network/connectionProxy";
import { asOneRequest, proxyOptionsFromConfig, PROXY_UNAVAILABLE } from "open-sse/utils/proxyScope.js";

// Usage handlers wrap errors in their own message, so match the text as well.
function isProxyUnavailable(error) {
  return error?.code === PROXY_UNAVAILABLE || /Upstream proxy unavailable/.test(String(error?.message || ""));
}

function proxyUnavailableResponse() {
  return Response.json({
    error: "The connection's proxy is unavailable, so quota couldn't be read. The sign-in itself may still be valid.",
    proxyUnavailable: true,
  }, { status: 503 });
}
import { USAGE_APIKEY_PROVIDERS } from "@/shared/constants/providers";
import { isLeaseConnection } from "open-sse/services/minimaxCodeLease.js";
import { releaseRateLimitFromUsage } from "@/sse/services/auth.js";

// Detect auth-expired messages returned by usage providers instead of throwing
const AUTH_EXPIRED_PATTERNS = ["expired", "authentication", "unauthorized", "401", "re-authorize"];
function isAuthExpiredMessage(usage) {
  if (!usage?.message) return false;
  const msg = usage.message.toLowerCase();
  return AUTH_EXPIRED_PATTERNS.some((p) => msg.includes(p));
}

/**
 * GET /api/usage/[connectionId] - Get usage data for a specific connection
 */
export const GET = asOneRequest(async (request, { params }) => {
  let connection;
  try {
    const { connectionId } = await params;
    const force = new URL(request.url).searchParams.get("force") === "1";


    // Get connection from database
    connection = await getProviderConnectionById(connectionId);
    if (!connection) {
      return Response.json({ error: "Connection not found" }, { status: 404 });
    }

    // Allow OAuth connections, plus whitelisted apikey providers (glm/minimax/kiro/...)
    // Kiro's headless api-key flow persists authType "api_key" (underscore) while
    // generic apikey providers persist "apikey" — accept both spellings here.
    const isOAuth = connection.authType === "oauth";
    const isApikeyAuth =
      connection.authType === "apikey" || connection.authType === "api_key";
    const isApikeyEligible =
      isApikeyAuth && USAGE_APIKEY_PROVIDERS.includes(connection.provider);
    // Lease connections borrow the desktop app's token inside the usage handler.
    const isLease = isLeaseConnection(connection);

    if (!isOAuth && !isApikeyEligible && !isLease) {
      return Response.json({ message: "Usage not available for this connection" });
    }

    // Same proxy and strict semantics as the connection's upstream calls: a
    // strict pool fails here too rather than reaching the provider directly.
    const proxyOptions = proxyOptionsFromConfig(await resolveConnectionProxyConfig(connection.providerSpecificData));

    // Refresh credentials only for OAuth connections (apikey has no token refresh)
    if (isOAuth) {
      try {
        const result = await refreshAndUpdateCredentials(connection, false, proxyOptions);
        connection = result.connection;
      } catch (refreshError) {
        console.error("[Usage API] Credential refresh failed:", refreshError);
        // The sign-in may be fine: the connection's proxy could not be used.
        if (isProxyUnavailable(refreshError)) return proxyUnavailableResponse();
        return Response.json({
          error: `Credential refresh failed: ${refreshError.message}`
        }, { status: 401 });
      }
    }

    const isRateLimited = Number(connection.errorCode) === 429;
    const readOptions = { force: force || isRateLimited };
    const readStartedAt = Date.now();

    // Fetch usage from provider API
    let usage = await getUsageForProvider(connection, proxyOptions, readOptions);

    // If provider returned an auth-expired message instead of throwing,
    // force-refresh token and retry once (OAuth only)
    if (isOAuth && isAuthExpiredMessage(usage) && connection.refreshToken) {
      try {
        const retryResult = await refreshAndUpdateCredentials(connection, true, proxyOptions);
        connection = retryResult.connection;
        usage = await getUsageForProvider(connection, proxyOptions, readOptions);
      } catch (retryError) {
        console.warn(`[Usage] ${connection.provider}: force refresh failed: ${retryError.message}`);
      }
    }

    if (isRateLimited) {
      try {
        await releaseRateLimitFromUsage(connection.id, usage, readStartedAt);
      } catch (error) {
        console.warn(`[Usage] ${connection.provider}: failed to release 429 lock: ${error.message}`);
      }
    }

    return Response.json(usage);
  } catch (error) {
    const provider = connection?.provider ?? "unknown";
    console.warn(`[Usage] ${provider}: ${error.message}`);
    if (isProxyUnavailable(error)) return proxyUnavailableResponse();
    return Response.json({ error: error.message }, { status: 500 });
  }
});
