package dev.marzahn.regent.providers

import kotlin.io.encoding.Base64
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

private const val CLIENT_ID = "9d1c250a-e61b-44d9-88ed-5944d1962f5e"
private const val AUTHORIZE_URL = "https://claude.ai/oauth/authorize"
private const val TOKEN_URL = "https://api.anthropic.com/v1/oauth/token"
private const val SCOPES = "org:create_api_key user:profile user:inference"
private val JSON_HEADERS = mapOf("Content-Type" to "application/json", "Accept" to "application/json")

private val BASE64_URL = Base64.UrlSafe.withPadding(Base64.PaddingOption.ABSENT)
private val UNESCAPED_IN_A_QUERY = (('a'..'z') + ('A'..'Z') + ('0'..'9') + "*-._".toList()).toSet()

public class ClaudeTokens
internal constructor(
  public val accessToken: String?,
  public val refreshToken: String?,
  public val expiresIn: Double?,
  public val scope: String?,
)

public fun claudeCodeChallenge(codeVerifier: String): String =
  BASE64_URL.encode(sha256Hex(codeVerifier).hexToByteArray())

public fun claudeAuthorizeUrl(redirectUri: String, state: String, codeChallenge: String): String {
  val query =
    listOf(
      "code" to "true",
      "client_id" to CLIENT_ID,
      "response_type" to "code",
      "redirect_uri" to redirectUri,
      "scope" to SCOPES,
      "code_challenge" to codeChallenge,
      "code_challenge_method" to "S256",
      "state" to state,
    )
  return "$AUTHORIZE_URL?" + query.joinToString("&") { (name, value) -> "$name=${escapedForQuery(value)}" }
}

public fun claudeTokenExchangeRequest(
  pastedCode: String,
  redirectUri: String,
  codeVerifier: String,
  state: String?,
): ClaudeHttpRequest {
  val parts = pastedCode.split('#')
  val stateInCode = parts.getOrNull(1)?.ifEmpty { null }
  return tokenRequest(
    "code" to parts.first(),
    "state" to (stateInCode ?: state),
    "grant_type" to "authorization_code",
    "client_id" to CLIENT_ID,
    "redirect_uri" to redirectUri,
    "code_verifier" to codeVerifier,
  )
}

public fun claudeTokenRefreshRequest(refreshToken: String): ClaudeHttpRequest =
  tokenRequest("grant_type" to "refresh_token", "refresh_token" to refreshToken, "client_id" to CLIENT_ID)

public fun claudeTokensIn(reply: JsonElement): ClaudeTokens? =
  (reply as? JsonObject)?.let {
    ClaudeTokens(
      accessToken = it["access_token"].stringOrNull(),
      refreshToken = it["refresh_token"].stringOrNull(),
      expiresIn = (it["expires_in"] as? JsonPrimitive)?.doubleOrNull?.takeIf(Double::isFinite),
      scope = it["scope"].stringOrNull(),
    )
  }

public fun refreshedClaudeTokensIn(reply: JsonElement, refreshToken: String): ClaudeTokens {
  val received = claudeTokensIn(reply)
  return ClaudeTokens(
    accessToken = received?.accessToken,
    refreshToken = received?.refreshToken?.ifEmpty { null } ?: refreshToken,
    expiresIn = received?.expiresIn,
    scope = null,
  )
}

private fun tokenRequest(vararg fields: Pair<String, String?>): ClaudeHttpRequest =
  ClaudeHttpRequest(
    method = "POST",
    url = TOKEN_URL,
    headers = JSON_HEADERS,
    body = JsonObject(fields.toMap().mapValues { (_, value) -> JsonPrimitive(value) }).toJsonText(),
  )

private fun escapedForQuery(text: String): String = buildString {
  for (byte in text.encodeToByteArray()) {
    when (val character = byte.toInt().toChar()) {
      ' ' -> append('+')
      in UNESCAPED_IN_A_QUERY -> append(character)
      else -> append('%').append(byte.toHexString(HexFormat.UpperCase))
    }
  }
}
