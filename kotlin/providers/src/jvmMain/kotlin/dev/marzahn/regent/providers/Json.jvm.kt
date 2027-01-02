package dev.marzahn.regent.providers

import java.math.BigDecimal
import java.math.MathContext
import java.math.RoundingMode
import kotlinx.serialization.SerializationException
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

private const val LARGEST_ARRAY_INDEX = 4294967294L
private const val DIGITS_FOR_ANY_DOUBLE = 17
private val NEAREST_FIRST = listOf(RoundingMode.HALF_EVEN, RoundingMode.DOWN, RoundingMode.UP)
private val POINT_POSITIONS_WITHOUT_EXPONENT = -5..21
internal val LONE_SURROGATE: Regex = Regex("\\p{Cs}")
private val VALID_LITERAL = Regex("true|false|null|-?(0|[1-9][0-9]*)(\\.[0-9]+)?([eE][+-]?[0-9]+)?")

public actual fun JsonElement.toJsonText(): String = buildString { appendJson(this@toJsonText) }

internal actual fun parsedJsonObject(text: String): JsonObject? =
  try {
    (Json.parseToJsonElement(text) as? JsonObject)?.takeIf {
      it.hasOnlyValidLiterals() && !hasControlCharacterInString(text)
    }
  } catch (_: SerializationException) {
    null
  }

private fun JsonElement.hasOnlyValidLiterals(): Boolean =
  when (this) {
    is JsonPrimitive -> isString || VALID_LITERAL.matches(content)
    is JsonArray -> all { it.hasOnlyValidLiterals() }
    is JsonObject -> values.all { it.hasOnlyValidLiterals() }
  }

private fun hasControlCharacterInString(json: String): Boolean {
  var isInString = false
  var isEscaped = false
  for (character in json) {
    if (isInString && character < ' ') return true
    if (character == '"' && !isEscaped) isInString = !isInString
    isEscaped = character == '\\' && !isEscaped
  }
  return false
}

private fun StringBuilder.appendJson(json: JsonElement) {
  when (json) {
    is JsonNull -> append("null")
    is JsonPrimitive if json.isString -> append(stringText(json))
    is JsonPrimitive -> append(json.doubleOrNull?.let(::numberText) ?: json.content)
    is JsonArray -> appendAll(json, '[', ']') { appendJson(it) }
    is JsonObject ->
      appendAll(inJavaScriptOrder(json.keys), '{', '}') { key ->
        append(stringText(JsonPrimitive(key))).append(':')
        appendJson(json.getValue(key))
      }
  }
}

private fun <T> StringBuilder.appendAll(items: List<T>, open: Char, close: Char, appendItem: (T) -> Unit) {
  append(open)
  items.forEachIndexed { index, item ->
    if (index > 0) append(',')
    appendItem(item)
  }
  append(close)
}

private fun stringText(string: JsonPrimitive): String =
  string.toString().replace(LONE_SURROGATE) { "\\u" + it.value.single().code.toString(16) }

private fun numberText(number: Double): String {
  if (!number.isFinite()) return "null"
  val shortest = shortestDecimal(number)
  val pointPosition = shortest.precision() - shortest.scale()
  if (pointPosition in POINT_POSITIONS_WITHOUT_EXPONENT) return shortest.toPlainString()

  val digits = shortest.unscaledValue().abs().toString()
  val sign = if (number < 0) "-" else ""
  val fraction = if (digits.length > 1) ".${digits.drop(1)}" else ""
  val exponent = pointPosition - 1
  return "$sign${digits.first()}${fraction}e${if (exponent > 0) "+" else ""}$exponent"
}

private fun shortestDecimal(number: Double): BigDecimal =
  (1..DIGITS_FOR_ANY_DOUBLE)
    .asSequence()
    .flatMap { digits -> NEAREST_FIRST.map { BigDecimal(number).round(MathContext(digits, it)) } }
    .first { it.toDouble() == number }
    .stripTrailingZeros()

private fun inJavaScriptOrder(keys: Set<String>): List<String> {
  val (indexes, names) = keys.partition(::isArrayIndex)
  return indexes.sortedBy(String::toLong) + names
}

private fun isArrayIndex(key: String): Boolean {
  val index = key.toLongOrNull() ?: return false
  return index in 0..LARGEST_ARRAY_INDEX && index.toString() == key
}
