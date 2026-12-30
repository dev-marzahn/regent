package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray

class ClaudeMessagesTest {
  @Test
  fun aPassedThroughRequestIsCleanedAndMarkedAsItsFixtureSays() =
    forEachFixture("messages") { input, expected ->
      if (input.text("step") == "passthrough") assertSameJsonText(expected, passedThrough(input))
    }

  private fun passedThrough(input: JsonObject): JsonObject {
    val request = input.body()
    val cleaned = cleanClaudeMessages(request, input.required("provider"), signaturesSeenIn(input)).request
    return markClaudeCache(cleaned, asksForOneHourClaudeCache(request))
  }

  private fun signaturesSeenIn(input: JsonObject): Set<String> {
    val earlierReply = input.getValue("earlierReply")
    if (earlierReply == JsonNull) return emptySet()
    return parsed(earlierReply).getValue("content").jsonArray.mapNotNull { (it as JsonObject).text("signature") }.toSet()
  }
}
