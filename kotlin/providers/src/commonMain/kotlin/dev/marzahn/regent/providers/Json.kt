package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

public expect fun JsonObject.toJsonText(): String

internal fun JsonObject.with(field: String, value: JsonElement): JsonObject = JsonObject(this + (field to value))

internal fun JsonElement?.stringOrNull(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
