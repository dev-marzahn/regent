package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

private const val BILLING_FIELD = "x-anthropic-billing-header"
private const val BILLING_PREFIX = "$BILLING_FIELD:"
internal val FIELDS_FOR_BILLING_TEXT: Set<String> = setOf("system", BILLING_FIELD)

private const val BUILD_HASH_SALT = "59cf53e54c78"
private const val BUILD_HASH_LENGTH = 3
private const val CHARACTER_PAST_THE_END = '0'
private val BUILD_HASH_POSITIONS = listOf(4, 7, 20)
private val LONE_SURROGATE = Regex("\\p{Cs}")

private const val UNSIGNED = "00000"
private const val SIGNATURE_SEED = 0x4d659218e32a3268uL
private const val SIGNATURE_BITS = 0xfffffuL
private val MODEL_FIELD = Regex("\"model\":\"[^\"]*\"")
private val MAX_TOKENS_FIELD = Regex("\"max_tokens\":[0-9]+,|,?\"max_tokens\":[0-9]+")

private const val SYSTEM_REMINDER_TAG = "<system-reminder>"
private const val JAVASCRIPT_WHITESPACE =
  "\t\n\u000B\u000C\r \u00A0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200A" +
    "\u2028\u2029\u202F\u205F\u3000\uFEFF"

public fun hasClaudeBillingHeader(request: JsonObject): Boolean =
  FIELDS_FOR_BILLING_TEXT.any { request[it].isBillingText() } ||
    (request["system"] as? JsonArray).orEmpty().any { it.isBillingBlock() }

public fun withoutClaudeBillingHeader(request: JsonObject): JsonObject =
  JsonObject(
    request.withoutBillingBlocks().filterNot { (field, value) ->
      field in FIELDS_FOR_BILLING_TEXT && value.isBillingText()
    }
  )

public fun withClaudeBillingHeader(request: JsonObject, cliVersion: String, entrypoint: String): JsonObject =
  if (hasClaudeBillingHeader(request)) request
  else request.withBillingBlock(cliVersion, entrypoint, signature = UNSIGNED)

public fun signClaudeRequest(request: JsonObject, cliVersion: String, entrypoint: String): JsonObject {
  val withoutBilling = withoutClaudeBillingHeader(request)
  val unsigned = withoutBilling.withBillingBlock(cliVersion, entrypoint, signature = UNSIGNED)
  return withoutBilling.withBillingBlock(cliVersion, entrypoint, signature = signatureOf(unsigned))
}

private fun JsonObject.withoutBillingBlocks(): JsonObject {
  val blocks = this["system"] as? JsonArray ?: return this
  val kept = blocks.filterNot { it.isBillingBlock() }
  return when {
    kept.size == blocks.size -> this
    kept.isEmpty() -> JsonObject(this - "system")
    else -> with("system", JsonArray(kept))
  }
}

private fun JsonObject.withBillingBlock(cliVersion: String, entrypoint: String, signature: String): JsonObject {
  val buildHash = buildHashOf(firstUserText(), cliVersion)
  val billing =
    textBlock("$BILLING_PREFIX cc_version=$cliVersion.$buildHash; cc_entrypoint=$entrypoint; cch=$signature;")
  val clientBlocks =
    (this["system"] as? JsonArray) ?: listOfNotNull(this["system"].stringOrNull()?.let(::textBlock))
  return with("system", JsonArray(listOf(billing) + clientBlocks))
}

private fun textBlock(text: String): JsonObject =
  buildJsonObject {
    put("type", "text")
    put("text", text)
  }

private fun JsonElement?.isBillingText(): Boolean = stringOrNull()?.startsWith(BILLING_PREFIX) == true

private fun JsonElement.isBillingBlock(): Boolean = (this as? JsonObject)?.get("text").isBillingText()

private fun JsonObject.firstUserText(): String =
  (this["messages"] as? JsonArray)
    .orEmpty()
    .asSequence()
    .filterIsInstance<JsonObject>()
    .filter { it["role"].stringOrNull() == "user" }
    .firstNotNullOfOrNull { ownText(it["content"]) }
    .orEmpty()

private fun ownText(content: JsonElement?): String? {
  if (content !is JsonArray) return content.stringOrNull()
  val texts =
    content.filterIsInstance<JsonObject>().filter { it["type"].stringOrNull() == "text" }.mapNotNull {
      it["text"].stringOrNull()
    }
  return texts.firstOrNull { !it.isSystemReminder() } ?: texts.firstOrNull()
}

private fun String.isSystemReminder(): Boolean =
  trimStart { it in JAVASCRIPT_WHITESPACE }.take(SYSTEM_REMINDER_TAG.length).lowercase() == SYSTEM_REMINDER_TAG

private fun buildHashOf(text: String, cliVersion: String): String {
  val sampled = BUILD_HASH_POSITIONS.map { text.getOrElse(it) { CHARACTER_PAST_THE_END } }.joinToString("")
  return sha256Hex(BUILD_HASH_SALT + sampled.replace(LONE_SURROGATE, "\uFFFD") + cliVersion).take(BUILD_HASH_LENGTH)
}

private fun signatureOf(unsigned: JsonObject): String {
  val signedText = unsigned.toJsonText().replace(MODEL_FIELD, "\"model\":\"\"").replace(MAX_TOKENS_FIELD, "")
  val hash = xxHash64(signedText.encodeToByteArray(), SIGNATURE_SEED)
  return (hash and SIGNATURE_BITS).toString(16).padStart(UNSIGNED.length, '0')
}
