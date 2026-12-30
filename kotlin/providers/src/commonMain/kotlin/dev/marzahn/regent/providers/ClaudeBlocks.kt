package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal fun textBlock(text: String): JsonObject =
  buildJsonObject {
    put("type", "text")
    put("text", text)
  }

internal fun blocksIn(content: JsonElement?): List<JsonElement> =
  content as? JsonArray ?: listOfNotNull(content.stringOrNull()?.let(::textBlock))

internal fun JsonElement?.roleOrNull(): String? = (this as? JsonObject)?.get("role").stringOrNull()

internal fun JsonElement?.typeOrNull(): String? = (this as? JsonObject)?.get("type").stringOrNull()

internal fun JsonElement?.listedBlocks(): List<JsonElement> =
  ((this as? JsonObject)?.get("content") as? JsonArray).orEmpty()

internal fun JsonElement.isThinking(): Boolean = typeOrNull().let { it == "thinking" || it == "redacted_thinking" }

internal fun JsonElement.isBlankText(): Boolean = isBlank(type = "text", field = "text")

internal fun JsonElement.isBlankThinking(): Boolean = isBlank(type = "thinking", field = "thinking")

private fun JsonElement.isBlank(type: String, field: String): Boolean =
  typeOrNull() == type && (this as JsonObject)[field].toJavaScriptText().trimLikeJavaScript().isEmpty()

internal fun JsonObject.withContentInList(): JsonObject {
  val block = this["content"] as? JsonObject ?: return this
  return with("content", JsonArray(listOf(block.withoutCacheMarker())))
}
