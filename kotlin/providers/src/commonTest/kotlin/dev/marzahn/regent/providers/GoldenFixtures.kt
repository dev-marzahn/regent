package dev.marzahn.regent.providers

import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private const val LARGEST_ARRAY_INDEX = 4294967294L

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
  assertEquals(textOf(parsed(expected)), textOf(actual))

private fun textOf(json: JsonElement): String =
  when (json) {
    is JsonNull -> "null"
    is JsonPrimitive -> if (json.isString) json.toString() else numberText(json) ?: json.content
    is JsonArray -> json.joinToString(",", "[", "]", transform = ::textOf)
    is JsonObject ->
      inJavaScriptOrder(json.keys).joinToString(",", "{", "}") { key ->
        "${JsonPrimitive(key)}:${textOf(json.getValue(key))}"
      }
  }

private fun numberText(json: JsonPrimitive): String? = json.doubleOrNull?.let { (it + 0.0).toString() }

private fun inJavaScriptOrder(keys: Set<String>): List<String> {
  val (indexes, names) = keys.partition(::isArrayIndex)
  return indexes.sortedBy(String::toLong) + names
}

private fun isArrayIndex(key: String): Boolean {
  val index = key.toLongOrNull() ?: return false
  return index in 0..LARGEST_ARRAY_INDEX && index.toString() == key
}
