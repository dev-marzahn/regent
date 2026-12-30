package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlinx.serialization.json.JsonObject

class ClaudeIdentityTest {
  @Test
  fun aRequestGetsTheIdentityItsFixtureSays() =
    forEachFixture("identity") { input, expected ->
      if (input.text("step") == "identify") assertSameJsonText(expected, identified(input.body(), input))
    }

  @Test
  fun aTranslatedRequestGetsTheBillingHeaderAndUserIdItsFixtureSays() =
    forEachFixture("identity") { input, expected ->
      if (input.text("step") == "cloak") assertSameJsonText(expected, cloaked(input))
    }

  private fun cloaked(input: JsonObject): JsonObject {
    val token = input.required("accessToken")
    if (!isClaudeSubscriptionToken(token)) return input.body()
    val billed = withClaudeBillingHeader(input.body(), input.required("cliVersion"), ENTRYPOINT)
    return withMissingClaudeUserId(billed, token, input.required("sessionId"), randomSessionId = "unused")
  }
}
