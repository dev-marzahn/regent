package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.int
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private const val ANTHROPIC = "https://api.anthropic.com/v1"

class ClaudeMessagesTest {
  @Test
  fun aPassedThroughRequestIsCleanedAndMarkedAsItsFixtureSays() =
    forEachFixture("messages") { input, expected ->
      if (input.text("step") == "passthrough") assertSameJsonText(expected, passedThrough(input))
    }

  @Test
  fun aTranslatedRequestIsPreparedAsItsFixtureSays() =
    forEachFixture("messages") { input, expected ->
      if (input.text("step") == "translated") {
        val prepared = prepared(input)
        assertSameJsonText(expected.jsonObject.getValue("body"), prepared.request)
        assertEquals(expected.jsonObject.getValue("restoredThinking"), restoredIn(prepared))
      }
    }

  private fun prepared(input: JsonObject): PreparedClaudeRequest {
    val capabilities = input.getValue("capabilities").jsonObject
    val limits =
      ClaudeModelLimits(
        maxOutput = capabilities.getValue("maxOutput").jsonPrimitive.int,
        thinkingOffType = capabilities.text("thinkingOffType"),
        forcedToolChoice = capabilities.getValue("forcedToolChoice").jsonPrimitive.boolean,
      )
    val memory = ClaudeThinkingMemory(signaturesSeenIn(input), repliesKeptFrom(input))
    return prepareTranslatedClaudeRequest(input.body(), input.required("provider"), limits, memory)
  }

  private fun repliesKeptFrom(input: JsonObject): Map<String, List<KeptClaudeThinking>> {
    val earlierReply = input.getValue("earlierReply")
    if (earlierReply == JsonNull) return emptyMap()
    val (calls, thinking) =
      parsed(earlierReply).getValue("content").jsonArray.map { it.jsonObject }.partition { it.text("type") == "tool_use" }
    val call = calls.single().required("id")
    return mapOf(call to listOf(KeptClaudeThinking(call, thinking)))
  }

  private fun restoredIn(prepared: PreparedClaudeRequest): JsonElement {
    val restored =
      prepared.restoredThinking.map {
        JsonObject(mapOf("toolUseId" to JsonPrimitive(it.toolUseId), "blocks" to JsonArray(it.blocks)))
      }
    return if (restored.isEmpty()) JsonNull else JsonArray(restored)
  }

  private fun passedThrough(input: JsonObject): JsonObject {
    val request = input.body()
    val cleaned =
      cleanClaudeMessages(
        request,
        input.required("provider"),
        signaturesSeenIn(input),
        reachesAnthropic = input.text("baseUrl") == ANTHROPIC,
      )
    return markClaudeCache(cleaned.request, asksForOneHourClaudeCache(request))
  }

  private fun signaturesSeenIn(input: JsonObject): Set<String> {
    val earlierReply = input.getValue("earlierReply")
    if (earlierReply == JsonNull) return emptySet()
    return parsed(earlierReply).getValue("content").jsonArray.mapNotNull { (it as JsonObject).text("signature") }.toSet()
  }
}
