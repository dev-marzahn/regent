package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.double

@JsName("Object")
private external object JsObjects {
  fun entries(value: Any): Array<Array<Any?>>

  fun fromEntries(entries: Array<Array<Any?>>): Any
}

internal fun jsonObjectOf(value: Any): JsonObject =
  JsonObject(
    JsObjects.entries(value)
      .filter { (_, field) -> field !== undefined }
      .associate { (key, field) -> key as String to jsonElementOf(field) },
  )

private fun jsonElementOf(value: Any?): JsonElement =
  when (value) {
    null -> JsonNull
    is String -> JsonPrimitive(value)
    is Boolean -> JsonPrimitive(value)
    is Number -> JsonPrimitive(value)
    is Array<*> -> JsonArray(value.map(::jsonElementOf))
    else -> jsonObjectOf(value)
  }

internal fun JsonObject.toJs(): Any =
  JsObjects.fromEntries(entries.map { (key, field) -> arrayOf(key, field.toJsValue()) }.toTypedArray())

private fun JsonElement.toJsValue(): Any? =
  when (this) {
    is JsonNull -> null
    is JsonPrimitive -> if (isString) content else booleanOrNull ?: double
    is JsonArray -> map { it.toJsValue() }.toTypedArray()
    is JsonObject -> toJs()
  }
