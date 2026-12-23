package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonObject

public actual fun JsonObject.toJsonText(): String = JSON.stringify(toJs())
