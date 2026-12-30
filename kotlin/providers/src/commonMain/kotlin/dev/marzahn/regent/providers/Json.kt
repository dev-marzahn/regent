package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

public expect fun JsonObject.toJsonText(): String

internal expect fun parsedJsonObject(text: String): JsonObject?

internal fun JsonObject.with(field: String, value: JsonElement): JsonObject = JsonObject(this + (field to value))

internal fun JsonObject.without(field: String): JsonObject = if (field in this) JsonObject(this - field) else this

internal fun JsonElement?.stringOrNull(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
