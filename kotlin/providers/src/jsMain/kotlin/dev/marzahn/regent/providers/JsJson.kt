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

  fun defineProperty(target: dynamic, key: String, descriptor: dynamic)
}

internal fun jsonObjectOf(value: Any): JsonObject =
  StackSafeConversion().run { jsonObjectOf(value).also { fillAll() } }

internal fun jsonObjectOf(value: Any, fields: Set<String>): JsonObject {
  val picked: dynamic = js("({})")
  for (field in fields) picked[field] = value.asDynamic()[field]
  return jsonObjectOf(picked.unsafeCast<Any>())
}

internal fun JsonObject.toJs(): Any =
  StackSafeConversion().run { jsObjectOf(this@toJs).also { fillAll() } }

private class StackSafeConversion {
  private val unfilled = ArrayDeque<() -> Unit>()

  fun fillAll() {
    while (unfilled.isNotEmpty()) unfilled.removeLast().invoke()
  }

  fun jsonObjectOf(value: Any): JsonObject {
    val fields = LinkedHashMap<String, JsonElement>()
    unfilled.addLast {
      for ((key, field) in JsObjects.entries(value)) {
        if (field !== undefined) fields[key as String] = jsonElementOf(field)
      }
    }
    return JsonObject(fields)
  }

  private fun jsonElementOf(value: Any?): JsonElement =
    when (value) {
      null -> JsonNull
      is String -> JsonPrimitive(value)
      is Boolean -> JsonPrimitive(value)
      is Number -> JsonPrimitive(value)
      is Array<*> -> jsonArrayOf(value)
      else -> jsonObjectOf(value)
    }

  private fun jsonArrayOf(values: Array<*>): JsonArray {
    val items = ArrayList<JsonElement>(values.size)
    unfilled.addLast { values.mapTo(items) { jsonElementOf(it) } }
    return JsonArray(items)
  }

  fun jsObjectOf(json: JsonObject): Any {
    val target: dynamic = js("({})")
    unfilled.addLast { for ((key, field) in json) setField(target, key, jsValueOf(field)) }
    return target.unsafeCast<Any>()
  }

  private fun jsValueOf(json: JsonElement): Any? =
    when (json) {
      is JsonNull -> null
      is JsonPrimitive -> if (json.isString) json.content else json.booleanOrNull ?: json.double
      is JsonArray -> jsArrayOf(json)
      is JsonObject -> jsObjectOf(json)
    }

  private fun jsArrayOf(json: JsonArray): Array<Any?> {
    val items = arrayOfNulls<Any>(json.size)
    unfilled.addLast { json.forEachIndexed { index, item -> items[index] = jsValueOf(item) } }
    return items
  }

  private fun setField(target: dynamic, key: String, value: Any?) {
    if (key == "__proto__") {
      val descriptor: dynamic = js("({ enumerable: true, configurable: true, writable: true })")
      descriptor.value = value
      JsObjects.defineProperty(target, key, descriptor)
    } else {
      target[key] = value
    }
  }
}
