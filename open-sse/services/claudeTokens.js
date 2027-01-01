import { claudeTokenRefreshRequest, refreshedClaudeTokensIn } from "@regent/providers";
import { proxyAwareFetch } from "../utils/proxyFetch.js";
import { dedupRefresh } from "./tokenRefresh/dedup.js";

export function sendClaudeTokenRequest(request, proxyOptions = null) {
  const { method, url, headers } = request;
  const options = { method, headers: Object.fromEntries(headers), body: request.body() };
  return proxyAwareFetch(url, options, proxyOptions);
}

const sendRefresh = (refreshToken, proxyOptions) =>
  sendClaudeTokenRequest(claudeTokenRefreshRequest(refreshToken), proxyOptions);

const readRefresh = async (response, refreshToken) =>
  refreshedClaudeTokensIn(await response.json(), refreshToken);

export async function refreshClaudeTokens(refreshToken, proxyOptions) {
  const response = await sendRefresh(refreshToken, proxyOptions);
  return response.ok ? readRefresh(response, refreshToken) : null;
}

async function refreshAndLog(refreshToken, log) {
  const response = await sendRefresh(refreshToken);
  if (!response.ok) {
    log?.error?.("TOKEN_REFRESH", "Failed to refresh token for claude", {
      status: response.status,
      error: await response.text(),
    });
    return null;
  }

  const tokens = await readRefresh(response, refreshToken);
  log?.info?.("TOKEN_REFRESH", "Successfully refreshed token for claude", {
    hasNewAccessToken: !!tokens.accessToken,
    hasNewRefreshToken: tokens.refreshToken !== refreshToken,
    expiresIn: tokens.expiresIn,
  });
  return tokens;
}

export async function refreshClaudeOAuthToken(refreshToken, log) {
  if (!refreshToken) {
    log?.warn?.("TOKEN_REFRESH", "No refresh token available for provider: claude");
    return null;
  }

  const refresh = (safeLog) =>
    refreshAndLog(refreshToken, safeLog).catch((error) => {
      safeLog?.error?.("TOKEN_REFRESH", "Error refreshing token for claude", {
        error: error.message,
      });
      return null;
    });
  return dedupRefresh("claude", refreshToken, refresh, log);
}
