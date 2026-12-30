package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val JAVASCRIPT_WHITESPACE =
  "\t\n\u000B\u000C\r \u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A" +
    "\u2028\u2029\u202F\u205F\u3000\uFEFF"

internal val JAVASCRIPT_FALSY: Set<JsonElement?> =
  setOf(null, JsonNull, JsonPrimitive(""), JsonPrimitive(false), JsonPrimitive(0))

internal fun JsonElement?.isTruthy(): Boolean =
  this is JsonObject || this is JsonArray || this !in JAVASCRIPT_FALSY

internal fun String.trimLikeJavaScript(): String = trim { it in JAVASCRIPT_WHITESPACE }

internal fun JsonElement?.toJavaScriptText(): String =
  when (this) {
    null, JsonNull -> ""
    is JsonPrimitive -> content
    is JsonArray -> joinToString(",") { it.toJavaScriptText() }
    is JsonObject -> "[object Object]"
  }
