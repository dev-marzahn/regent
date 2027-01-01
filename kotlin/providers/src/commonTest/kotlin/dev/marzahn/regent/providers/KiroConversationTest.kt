package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject

class KiroConversationTest {
  @Test
  fun aConversationIsOrderedAsItsFixtureSays() =
    forEachFixture("conversation", provider = "kiro") { input, expected ->
      val tools = describeKiroTools(input.getValue("tools").jsonArray)
      val turns = input.getValue("turns").jsonArray.map { it.jsonObject }

      val ordered = orderKiroConversation(turns, input.required("modelId"), tools)

      val actual =
        mapOf(
          "history" to JsonArray(ordered.history),
          "currentMessage" to ordered.currentMessage,
          "problems" to JsonArray(ordered.problems.map(::JsonPrimitive)),
        )
      assertEquals(expected.toJsonText(), JsonObject(actual).toJsonText())
    }

  @Test
  fun toolsAreDescribedAsTheirFixtureSays() =
    forEachFixture("tools", provider = "kiro") { input, expected ->
      val tools = describeKiroTools(input.getValue("tools").jsonArray)

      val actual =
        mapOf(
          "specifications" to JsonArray(tools.specifications),
          "originalNames" to JsonObject(tools.originalNames.mapValues { (_, name) -> JsonPrimitive(name) }),
        )
      assertEquals(expected.toJsonText(), JsonObject(actual).toJsonText())
    }

  @Test
  fun eachProblemKiroRefusesIsNamedWithItsTurn() {
    val turns =
      turnsOf(
        """[
          {"userInputMessage":{"content":"Go.","userInputMessageContext":{"toolResults":[{"toolUseId":"t0"}]}}},
          {"assistantResponseMessage":{"content":"","toolUses":[
            {"toolUseId":"t1","name":"run"},{"toolUseId":"t1","name":"gone"}]}},
          {"assistantResponseMessage":{"content":"Again."}},
          {"userInputMessage":{"content":""}}
        ]"""
      )

    assertEquals(
      listOf("pair:1", "id:1", "spec:1", "role:2", "role:3", "orphan:0", "current"),
      problemsKiroRefuses(turns, setOf("run")),
    )
  }

  private fun turnsOf(json: String): List<JsonObject> = Json.parseToJsonElement(json).jsonArray.map { it.jsonObject }
}
