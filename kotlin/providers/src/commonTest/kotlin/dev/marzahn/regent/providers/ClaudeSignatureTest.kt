package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlinx.serialization.json.JsonObject

private const val THIRD_PARTY_GATEWAY = "https://gateway.example/v1"

class ClaudeSignatureTest {
  @Test
  fun aRequestIsSignedAsItsFixtureSays() =
    forEachFixture("signature") { input, expected ->
      if (input.text("step") == "sign") assertSameJsonText(expected, signed(input.body(), input))
    }

  @Test
  fun aRequestGoesThroughEveryStepAsItsFixtureSays() =
    forEachFixture("signature") { input, expected ->
      if (input.text("step") == "finalize") assertSameJsonText(expected, finalized(input))
    }

  private fun finalized(input: JsonObject): JsonObject {
    if (input.text("baseUrl") == THIRD_PARTY_GATEWAY) return withoutClaudeBillingHeader(input.body())
    val cleaned = cleaned(input)
    if (!isClaudeSubscriptionToken(input.text("accessToken").orEmpty())) return cleaned
    return signed(identified(withoutClaudeBillingHeader(cleaned), input), input)
  }

  private fun signed(request: JsonObject, input: JsonObject): JsonObject =
    signClaudeRequest(request, input.required("cliVersion"), ENTRYPOINT)
}
