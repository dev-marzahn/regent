package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

public fun renameBlock(block: JsonObject, name: String): JsonObject =
  JsonObject(block + ("name" to JsonPrimitive(name)))
