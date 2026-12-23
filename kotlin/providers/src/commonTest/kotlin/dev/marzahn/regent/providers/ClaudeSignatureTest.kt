package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonPrimitive

private const val ENTRYPOINT = "cli"
private const val THIRD_PARTY_GATEWAY = "https://gateway.example/v1"

class ClaudeSignatureTest {
  @Test
  fun aRequestIsSignedAsItsFixtureSays() =
    forEachFixture("signature") { input, expected ->
      if (input.text("step") == "sign") assertSameJsonText(expected, signed(parsed(input.getValue("body")), input))
    }

  @Test
  fun aRequestWithIdentityIsSignedAsItsFixtureSays() =
    forEachFixture("signature") { input, expected ->
      val sent = parsed(expected)
      if (hasClaudeBillingHeader(sent)) assertSameJsonText(expected, signed(sent, input))
    }

  @Test
  fun aThirdPartyGatewayGetsNoBillingHeader() =
    forEachFixture("signature") { input, expected ->
      if (input.text("baseUrl") == THIRD_PARTY_GATEWAY) {
        assertSameJsonText(expected, withoutClaudeBillingHeader(parsed(input.getValue("body"))))
      }
    }

  @Test
  fun aTranslatedRequestGetsTheBillingHeaderItsFixtureSays() =
    forEachFixture("identity") { input, expected ->
      val sent = parsed(expected)
      if (input.text("step") == "cloak" && hasClaudeBillingHeader(sent)) {
        val billed = withClaudeBillingHeader(parsed(input.getValue("body")), input.version(), ENTRYPOINT)
        assertEquals(sent["system"], billed["system"])
      }
    }

  private fun signed(request: JsonObject, input: JsonObject): JsonObject =
    signClaudeRequest(request, input.version(), ENTRYPOINT)

  private fun JsonObject.version(): String = getValue("cliVersion").jsonPrimitive.content

  private fun JsonObject.text(field: String): String? = this[field]?.jsonPrimitive?.contentOrNull
}
