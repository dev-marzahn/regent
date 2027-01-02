package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

internal val NO_FIELDS: JsonObject = JsonObject(emptyMap())

public expect fun JsonElement.toJsonText(): String

internal expect fun parsedJsonObject(text: String): JsonObject?

internal fun JsonObject.given(field: String): JsonElement? = this[field].takeUnless { it is JsonNull }

internal fun JsonObject.with(field: String, value: JsonElement): JsonObject = JsonObject(this + (field to value))

internal fun JsonObject.without(field: String): JsonObject = if (field in this) JsonObject(this - field) else this

internal fun JsonObject.withList(field: String, items: List<JsonElement>): JsonObject =
  if (items.isEmpty()) without(field) else with(field, JsonArray(items))

internal fun JsonObject.withEach(field: String, change: (JsonObject) -> JsonObject): JsonObject {
  val items = this[field] as? JsonArray ?: return this
  return with(field, JsonArray(items.mapObjects(change)))
}

internal fun List<JsonElement>.mapObjects(change: (JsonObject) -> JsonObject): List<JsonElement> =
  map { if (it is JsonObject) change(it) else it }

internal fun List<JsonElement>.withItem(index: Int, change: (JsonObject) -> JsonObject): JsonArray =
  JsonArray(mapIndexed { position, item -> if (position == index && item is JsonObject) change(item) else item })

internal fun JsonElement?.stringOrNull(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
