package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonObject

private const val PROFILE_URL = "https://api.anthropic.com/api/oauth/profile"
private val ACCOUNT_ID = Regex("[0-9a-fA-F-]{36}")

public class ClaudeProfileRequest
internal constructor(
  public val method: String,
  public val url: String,
  private val headers: Map<String, String>,
) {
  public fun forEachHeader(send: (name: String, value: String) -> Unit) {
    headers.forEach { (name, value) -> send(name, value) }
  }
}

public fun claudeProfileRequest(accessToken: String, cliVersion: String, entrypoint: String): ClaudeProfileRequest? {
  if (!isClaudeSubscriptionToken(accessToken)) return null
  return ClaudeProfileRequest(
    method = "GET",
    url = PROFILE_URL,
    headers =
      mapOf(
        "Authorization" to "Bearer $accessToken",
        "Accept" to "application/json",
        "anthropic-beta" to "oauth-2025-04-20",
        "anthropic-version" to "2023-06-01",
        "User-Agent" to "claude-cli/$cliVersion (external, $entrypoint)",
      ),
  )
}

public fun claudeAccountIdIn(profile: JsonObject): String? =
  (profile["account"] as? JsonObject)?.get("uuid").stringOrNull()?.takeIf(ACCOUNT_ID::matches)
