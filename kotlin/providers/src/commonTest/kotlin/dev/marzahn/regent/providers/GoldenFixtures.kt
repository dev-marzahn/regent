package dev.marzahn.regent.providers

import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.boolean
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

internal const val ENTRYPOINT = "cli"

internal expect fun readGoldenFiles(folder: String): Map<String, String>

internal fun forEachFixture(
  part: String,
  provider: String = "claude-code",
  check: (input: JsonObject, expected: JsonElement) -> Unit,
) {
  val files = readGoldenFiles("$provider/$part")
  assertTrue(files.isNotEmpty(), "no fixtures in $part")
  for ((name, text) in files) {
    val fixture = Json.parseToJsonElement(text).jsonObject
    try {
      check(fixture.getValue("input").jsonObject, fixture.getValue("expected"))
    } catch (failure: AssertionError) {
      throw AssertionError("$part/$name: ${failure.message}")
    }
  }
}

internal fun parsed(text: JsonElement): JsonObject =
  Json.parseToJsonElement(text.jsonPrimitive.content).jsonObject

internal fun JsonObject.text(field: String): String? = this[field]?.jsonPrimitive?.contentOrNull

internal fun JsonObject.required(field: String): String = getValue(field).jsonPrimitive.content

internal fun JsonObject.body(): JsonObject = parsed(getValue("body"))

internal fun JsonElement.headerPairs(): List<Pair<String, String>> =
  jsonArray.map { header -> header.jsonArray.map { it.jsonPrimitive.content }.let { (name, value) -> name to value } }

internal fun ClaudeHttpRequest.headerPairs(): List<Pair<String, String>> = buildList {
  forEachHeader { name, value -> add(name to value) }
}

internal fun cleaned(input: JsonObject): JsonObject {
  val capabilities = input.getValue("capabilities").jsonObject
  return cleanClaudeParameters(
    input.body(),
    forcedToolChoice = capabilities.getValue("forcedToolChoice").jsonPrimitive.boolean,
    thinkingCanDisable = capabilities.getValue("thinkingCanDisable").jsonPrimitive.boolean,
  )
}

internal fun identified(request: JsonObject, input: JsonObject): JsonObject =
  withClaudeIdentity(
    request,
    connectionSeed = input.required("connectionId"),
    accountId = input.text("accountUuid"),
    sessionId = input.required("sessionId"),
  )

internal fun assertSameJsonText(expected: JsonElement, actual: JsonObject) =
  assertEquals(expected.jsonPrimitive.content, actual.toJsonText())
