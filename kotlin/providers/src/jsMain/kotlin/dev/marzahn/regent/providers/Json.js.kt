package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonObject

public actual fun JsonObject.toJsonText(): String = JSON.stringify(toJs())

internal actual fun parsedJsonObject(text: String): JsonObject? =
  try {
    jsonObjectOf(JSON.parse<Any>(text))
  } catch (_: Throwable) {
    null
  }
