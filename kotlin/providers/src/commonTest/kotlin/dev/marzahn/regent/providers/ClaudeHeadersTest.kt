package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlinx.serialization.json.JsonObject

private const val TOKEN = "sk-ant-oat01-PLANTED-4f1c"
private const val CLAUDE_CODE = "claude"
private const val ANTHROPIC_ADDRESS = "https://api.anthropic.com/v1"
private val SET_BY_REGENT_FOR_A_CUSTOM_PROVIDER = setOf("Content-Type", "Authorization", "x-api-key", "anthropic-version")

class ClaudeHeadersTest {
  @Test
  fun aSubscriptionRequestHasExactlyTheHeadersOfItsFixture() =
    forEachFixture("headers") { input, expected ->
      if (input.isForClaudeCode() && input.hasSubscriptionToken()) {
        assertEquals(expected.headerPairs(), chatRequest(input, input.required("accessToken"))?.headerPairs())
      }
    }

  @Test
  fun aRequestWithAnApiKeyHasTheHeadersOfItsFixtureButTheKey() =
    forEachFixture("headers") { input, expected ->
      if (input.isForClaudeCode() && !input.hasSubscriptionToken()) {
        val fixed = providerCatalog.single { it.id == CLAUDE_CODE }.headers.keys + "Content-Type" + "x-api-key"
        val headers = claudeCodeHeaders(chat(input), host(input))
        assertEquals(expected.headerPairs().filter { (name) -> name !in fixed - headers.keys }.toMap(), headers)
      }
    }

  @Test
  fun aRequestToACustomProviderHasTheHeadersOfItsFixture() =
    forEachFixture("headers") { input, expected ->
      if (!input.isForClaudeCode()) {
        val reachesAnthropic = input.text("baseUrl") == ANTHROPIC_ADDRESS
        val setByRegent = SET_BY_REGENT_FOR_A_CUSTOM_PROVIDER + if (reachesAnthropic) emptySet() else setOf("Accept")
        val headers =
          customAnthropicHeaders(chat(input), reachesAnthropic).mapValues { (_, value) ->
            if (reachesAnthropic) value else value.removePrefix("$CLAUDE_CODE_BETA,")
          }
        assertEquals(expected.headerPairs().filter { (name) -> name !in setByRegent }, headers.toList())
      }
    }

  @Test
  fun aTokenIsOnlyInTheAuthorizationHeader() =
    forEachFixture("headers") { input, _ ->
      val request = chatRequest(input, TOKEN)

      assertEquals("Bearer $TOKEN", request?.headerPairs()?.toMap()?.get("Authorization"))
      assertFalse(request?.headerPairs().orEmpty().any { (name, value) -> name != "Authorization" && TOKEN in value })
      assertFalse(TOKEN in "$request ${request?.url}")
      assertNull(chatRequest(input, "sk-ant-api03-PLANTED"))
    }

  private fun JsonObject.isForClaudeCode() = required("provider") == CLAUDE_CODE

  private fun JsonObject.hasSubscriptionToken() = isClaudeSubscriptionToken(text("accessToken").orEmpty())

  private fun host(input: JsonObject) = ClaudeHost(input.required("platform"), input.required("arch"))

  private fun clientHeaders(input: JsonObject) = input.getValue("clientHeaders").headerPairs().toMap()

  private fun chat(input: JsonObject) =
    ClaudeChat(input.required("model"), input.body(), clientHeaders(input), input.hasSubscriptionToken())

  private fun chatRequest(input: JsonObject, token: String) =
    claudeChatRequest(
      token,
      input.required("model"),
      input.body(),
      clientHeaders(input),
      host(input),
      input.required("cliVersion"),
    )
}
