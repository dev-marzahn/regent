package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val LONGEST_SIGNATURE = 32 * 1024 * 1024
private const val LONGEST_CONTINUED_VERSION = 5
private const val VERSION_FIELD = 0x08
private const val SIGNATURE_FIELD = 0x12
private const val CONTINUES = 0x80

private const val BASE64_DIGITS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/"

private const val PLACEHOLDER_SIGNATURE =
  "EpwGCkYIChgCKkCzVUuRrg7CcglSUWEef4rH6o35g9UYS8ZPe0/VomQTBsFx6sttYNj5l8GqgW6ejuHyYqpFToxIbZl0bw17l5dJ" +
    "EgzCnqDO0Z8fRlMrNgsaDLS1cnCjC53KBqE0CCIwAADQdo1eO+7qPAmo8J4WR3JPmr92S97kmvr5K1iPMiOpkZNj8mEXW8uzBoOJ" +
    "s/9ZKoMFiqHJ3UObwaJDqFOW70E9oCwDoc6jesaWVAEdN5vWfKMpIkjFJjECdjIdkxyJNJ8Ib8yXVal3qwE7uThoPRqSZDdHB5mm" +
    "wPEjWE/90cSYCbtX2YsJki1265CabBb8/QEkODXg4kgRrL+c8e8rRXz/dr1RswvaPuzEdGKHRNi9UooNUeOK4/ebx1KkP9YZttyo" +
    "hN9GWqlts36kOoW0Cfie/ABDgF9g534BPth/sstxDM6d79QlRmh6NxizyTF74DXJI34u0M4tTRchqE5pAq85SgdJaa+dix1yJPMj" +
    "i8m6nZkwJbscJb9rdc2MKyKWjz8QL2+rTSSuZ2F1k1qSsW0xNcI7qLcI12Vncfn/VqY6YOIZy/saZBR0ezXvN6g+UYbuIdyVg7Ay" +
    "IFZt3nbrO7/kmOEb2VKzygwklHGEIJHfFgMpH3JSrAzbZIowVHOF7VaJ+KXRFDCFin7hHTOiOsdg+1ij1mML9Z/x/9CP4b7OUcaQ" +
    "m1llDZPSHc6rZMNL3DdB+fW5YfmNgKU35S+7AMtA10nVILzDAk1UV4T2K9Do09JlI6rjOs9UuULlIN2Z0eE8YTlANR6uQcw7lMcd" +
    "fqYE8tke4rDKc2dDiaS5vVe45VewICNpdXGN11yw8QqH7p27CR1HtN30e0tHXOR3bIwWk/Yb6O5fTaKG6Ri8e5ZCPvdD9HqepVi1" +
    "88nM0iTjJqL58F3ni04ECIhcbyaQWnuTes1Kw4CMwiZDLQkk8Hgz7HkUOf1btQTF/0nhD7ry0n0hAEg2PaDM3V6TjOjf4hEldRme" +
    "qERcQF1PfgKb6ZM12rlIIfUqKACczWJSzTV158+47HX36o0cgux6nFlv/DE+sEiRVxgB"

internal val THINKING_PLACEHOLDER: JsonObject =
  buildJsonObject {
    put("type", "thinking")
    put("thinking", ".")
    put("signature", PLACEHOLDER_SIGNATURE)
  }

internal fun JsonObject.withPlaceholderSignature(): JsonObject =
  with("signature", THINKING_PLACEHOLDER.getValue("signature"))

internal fun isClaudeSignature(signature: String): Boolean {
  val encoded = signature.trimLikeJavaScript().substringAfter('#').trimLikeJavaScript()
  if (encoded.length > LONGEST_SIGNATURE) return false
  return when (encoded.firstOrNull()) {
    'E' -> startsWithSignatureField(encoded.asSequence())
    'R' -> isWrappedSignature(encoded)
    'C' -> isVersionedSignature(encoded)
    else -> false
  }
}

private fun startsWithSignatureField(encoded: Sequence<Char>): Boolean =
  base64Bytes(encoded).firstOrNull() == SIGNATURE_FIELD

private fun isWrappedSignature(encoded: String): Boolean {
  val inner = base64Bytes(encoded.asSequence()).map { it.toChar() }
  return inner.firstOrNull() == 'E' && startsWithSignatureField(inner)
}

private fun isVersionedSignature(encoded: String): Boolean {
  val bytes = base64Bytes(encoded.asSequence()).take(LONGEST_CONTINUED_VERSION + 3).toList()
  val continued = bytes.drop(1).take(LONGEST_CONTINUED_VERSION).takeWhile { it and CONTINUES != 0 }.size
  return bytes.firstOrNull() == VERSION_FIELD && bytes.getOrNull(continued + 2) == SIGNATURE_FIELD
}

private fun base64Bytes(encoded: Sequence<Char>): Sequence<Int> = sequence {
  var bits = 0
  var unread = 0
  for (digit in encoded.takeWhile { it != '=' }.map(::base64Value).filter { it >= 0 }) {
    bits = (bits shl 6 or digit) and 0xffff
    unread += 6
    if (unread >= 8) {
      unread -= 8
      yield(bits shr unread and 0xff)
    }
  }
}

private fun base64Value(digit: Char): Int =
  when (digit) {
    '-' -> BASE64_DIGITS.indexOf('+')
    '_' -> BASE64_DIGITS.indexOf('/')
    else -> BASE64_DIGITS.indexOf(digit)
  }
