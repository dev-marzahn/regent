package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.double
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private const val HTTP_OK = 200
private const val MARK = "PLANTED"
private const val ACCESS_TOKEN = "sk-ant-oat01-$MARK-access"
private const val REFRESH_TOKEN = "sk-ant-ort01-$MARK-refresh"
private const val CODE = "$MARK-code"
private const val VERIFIER = "$MARK-verifier"
private const val SESSION_HEADER = "x-claude-code-session-id"
private val SECRETS = listOf(ACCESS_TOKEN, REFRESH_TOKEN, CODE, VERIFIER)
private val HOST = ClaudeHost("linux", "x64")

class ClaudeSignInTest {
  @Test
  fun theSignInPageHasTheAddressOfItsFixture() =
    forEachFixture("sign-in") { input, expected ->
      val challenge = claudeCodeChallenge(input.required("codeVerifier"))

      assertEquals(expected.jsonObject.required("codeChallenge"), challenge)
      assertEquals(
        expected.jsonObject.required("url"),
        claudeAuthorizeUrl(input.required("redirectUri"), input.required("state"), challenge),
      )
    }

  @Test
  fun aCodeIsExchangedWithTheRequestOfItsFixture() =
    forEachFixture("token-exchange") { input, expected ->
      val request =
        claudeTokenExchangeRequest(
          input.required("code"),
          input.required("redirectUri"),
          input.required("codeVerifier"),
          input.text("state"),
        )

      assertSameRequest(expected, request)
      input.acceptedReply()?.let { assertSameTokens(expected, claudeTokensIn(it)) }
    }

  @Test
  fun aTokenIsRefreshedWithTheRequestOfItsFixture() =
    forEachFixture("token-refresh") { input, expected ->
      val refreshToken = input.required("refreshToken")

      assertSameRequest(expected, claudeTokenRefreshRequest(refreshToken))
      input.acceptedReply()?.let { assertSameTokens(expected, refreshedClaudeTokensIn(it, refreshToken)) }
    }

  @Test
  fun aReplyThatIsNotAnObjectHasNoTokens() {
    for (reply in listOf(JsonNull, JsonPrimitive(ACCESS_TOKEN), JsonPrimitive(1))) {
      assertNull(claudeTokensIn(reply))
      val refreshed = refreshedClaudeTokensIn(reply, REFRESH_TOKEN)
      assertNull(refreshed.accessToken)
      assertEquals(REFRESH_TOKEN, refreshed.refreshToken)
    }
  }

  @Test
  fun aSecretIsOnlyInTheBodyOfTheRequestThatNeedsIt() {
    val exchange = claudeTokenExchangeRequest(CODE, "http://localhost/callback", VERIFIER, "state")
    val refresh = claudeTokenRefreshRequest(REFRESH_TOKEN)

    assertEquals(listOf(CODE, VERIFIER), SECRETS.filter { it in exchange.body().orEmpty() })
    assertEquals(listOf(REFRESH_TOKEN), SECRETS.filter { it in refresh.body().orEmpty() })
    for (request in listOf(exchange, refresh)) {
      assertHidden("$request ${request.method} ${request.url} ${request.headerPairs()}")
    }
  }

  @Test
  fun aSecretIsInNoOutputOfAFunctionOnlyKotlinHas() {
    for (secret in SECRETS) {
      val userId = JsonObject(mapOf("user_id" to JsonPrimitive("{$secret")))
      val request = JsonObject(mapOf("metadata" to userId, "messages" to JsonPrimitive(secret)))
      val headers = mapOf("authorization" to "Bearer $secret", "x-api-key" to secret, "x-app" to "cli")
      assertHidden(claudeCodeChallenge(secret))
      assertHidden(isFromClaudeCode(request, headers))
      assertHidden(asksForOneHourClaudeCache(request))
      assertHidden(claudeSessionIdIn("{$secret"))

      val chat = claudeChatRequest(ACCESS_TOKEN, "claude-opus-5-5", request, headers, HOST, "2.1.0")
      val sent = chat?.headerPairs().orEmpty().toMap()
      assertEquals("Bearer $ACCESS_TOKEN", sent["Authorization"])
      assertHidden("$chat ${chat?.url} ${chat?.body()} ${sent - "Authorization"}")
    }
  }

  @Test
  fun aSessionIdTheClientSentIsRepeatedOnlyInTheSessionHeader() {
    for (secret in SECRETS) {
      val userId = "{\"session_id\":\"$secret\"}"
      val request = JsonObject(mapOf("metadata" to JsonObject(mapOf("user_id" to JsonPrimitive(userId)))))

      val chat = claudeChatRequest(ACCESS_TOKEN, "claude-opus-5-5", request, emptyMap(), HOST, "2.1.0")

      val sent = chat?.headerPairs().orEmpty().toMap()
      assertEquals(secret, claudeSessionIdIn(userId))
      assertEquals(secret, sent[SESSION_HEADER])
      assertHidden("$chat ${chat?.url} ${chat?.body()} ${sent - "Authorization" - SESSION_HEADER}")
    }
  }

  @Test
  fun aSecretIsInNoTextOfAnObjectThatHoldsIt() {
    val request = JsonObject(mapOf("messages" to JsonPrimitive(ACCESS_TOKEN)))
    val reply = JsonObject(mapOf("access_token" to JsonPrimitive(ACCESS_TOKEN)))
    val kept = KeptClaudeThinking("toolu_1", listOf(request))

    listOf(
        claudeTokensIn(reply),
        refreshedClaudeTokensIn(reply, REFRESH_TOKEN),
        claudeProfileRequest(ACCESS_TOKEN, "2.1.0", ENTRYPOINT),
        renameClaudeTools(request),
        CleanedClaudeRequest(request, setOf(ACCESS_TOKEN)),
        PreparedClaudeRequest(request, listOf(kept), setOf(ACCESS_TOKEN)),
        kept,
        ClaudeThinkingMemory(setOf(ACCESS_TOKEN), mapOf(ACCESS_TOKEN to listOf(kept))),
        KiroTools(listOf(request), mapOf(ACCESS_TOKEN to ACCESS_TOKEN)),
        KiroConversation(listOf(request), request, listOf(ACCESS_TOKEN)),
      )
      .forEach(::assertHidden)
  }

  private fun JsonObject.acceptedReply(): JsonElement? {
    val reply = getValue("reply").jsonObject
    val isAccepted = reply.getValue("status").jsonPrimitive.int == HTTP_OK
    return if (isAccepted) Json.parseToJsonElement(reply.required("body")) else null
  }

  private fun assertSameRequest(expected: JsonElement, actual: ClaudeHttpRequest) {
    val request = expected.jsonObject.getValue("request").jsonObject
    assertEquals(request.required("method"), actual.method)
    assertEquals(request.required("url"), actual.url)
    assertEquals(request.getValue("headers").headerPairs(), actual.headerPairs())
    assertEquals(request.required("body"), actual.body())
  }

  private fun assertSameTokens(expected: JsonElement, actual: ClaudeTokens?) {
    val tokens = expected.jsonObject["tokens"] as? JsonObject
    assertEquals(tokens == null, actual == null)
    assertEquals(tokens?.text("accessToken"), actual?.accessToken)
    assertEquals(tokens?.text("refreshToken"), actual?.refreshToken)
    assertEquals(tokens?.get("expiresIn")?.jsonPrimitive?.double, actual?.expiresIn)
    assertEquals(tokens?.text("scope"), actual?.scope)
  }

  private fun assertHidden(output: Any?) = assertFalse(MARK in "$output", "a secret is in $output")
}
