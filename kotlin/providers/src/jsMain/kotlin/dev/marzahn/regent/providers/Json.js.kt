package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

public actual fun JsonElement.toJsonText(): String = JSON.stringify(toJs())

internal actual fun parsedJsonObject(text: String): JsonObject? =
  try {
    jsonElementViewOf(JSON.parse<Any?>(text)) as? JsonObject
  } catch (_: Throwable) {
    null
  }
