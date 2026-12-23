package dev.marzahn.regent.providers

import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

internal expect fun readGoldenFiles(part: String): Map<String, String>

internal fun forEachFixture(part: String, check: (input: JsonObject, expected: JsonElement) -> Unit) {
  val files = readGoldenFiles(part)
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

internal fun assertSameJsonText(expected: JsonElement, actual: JsonObject) =
  assertEquals(expected.jsonPrimitive.content, actual.toJsonText())
