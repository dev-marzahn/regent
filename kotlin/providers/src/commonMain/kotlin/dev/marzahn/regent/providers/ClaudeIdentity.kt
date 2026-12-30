package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val SUBSCRIPTION_TOKEN_MARKER = "sk-ant-oat"
private const val IDENTITY_PROMPT = "You are Claude Code, Anthropic's official CLI for Claude."
private val IDENTITY_MARKERS = listOf("You are Claude Code", "Claude Agent SDK")

private const val SESSION_PREFIX = "claude:"
private val UUID = Regex("[0-9a-fA-F]{8}(-[0-9a-fA-F]{4}){3}-[0-9a-fA-F]{12}")
private val NO_FIELDS = JsonObject(emptyMap())

public fun isClaudeSubscriptionToken(token: String): Boolean = SUBSCRIPTION_TOKEN_MARKER in token

public fun withClaudeIdentity(
  request: JsonObject,
  connectionSeed: String,
  accountId: String?,
  sessionId: String,
): JsonObject = request.withIdentityPrompt().withUserIdOfConnection(connectionSeed, accountId, sessionId)

public fun withMissingClaudeUserId(
  request: JsonObject,
  token: String,
  sessionId: String,
  randomSessionId: String,
): JsonObject {
  val userId = request.metadata()["user_id"]
  if (userId in JAVASCRIPT_FALSY) {
    return request.withUserId(
      userIdOf(
        deviceId = sha256Hex("device:$token"),
        accountId = uuidFrom("account:$token"),
        sessionId = sessionUuid(sessionId, randomSessionId),
      )
    )
  }
  val fields = fieldsOfUserId(userId.stringOrNull().orEmpty())
  val clientSession = fields["session_id"].stringOrNull()
  if (clientSession == null || UUID.matches(clientSession)) return request
  return request.withUserId(fields.with("session_id", JsonPrimitive(sessionUuid(clientSession, randomSessionId))))
}

public fun claudeSessionIdIn(userId: String): String? {
  val session = if (userId.startsWith('{')) fieldsOfUserId(userId)["session_id"].stringOrNull() else userId
  return session?.withoutSessionPrefix()?.ifEmpty { null }
}

internal fun JsonObject.claudeUserId(): String = metadata()["user_id"].stringOrNull().orEmpty()

internal fun String.namesClaudeSession(): Boolean =
  if (startsWith('{')) fieldsOfUserId(this)["session_id"].stringOrNull().orEmpty().trimLikeJavaScript().isNotEmpty()
  else startsWith(SESSION_PREFIX, ignoreCase = true)

private fun JsonObject.withIdentityPrompt(): JsonObject {
  if (withoutClaudeBillingHeader(this).systemBlocks().any { it.namesClaudeCode() }) return this
  val isBlank = this["system"].stringOrNull()?.trimLikeJavaScript()?.isEmpty() == true
  val clientBlocks = if (isBlank) emptyList() else systemBlocks()
  return with("system", JsonArray(listOf(textBlock(IDENTITY_PROMPT)) + clientBlocks))
}

private fun JsonObject.withUserIdOfConnection(seed: String, accountId: String?, sessionId: String): JsonObject {
  val clientUserId = claudeUserId()
  val knownSessions = listOfNotNull(claudeSessionIdIn(clientUserId), sessionId)
  val parentSession = fieldsOfUserId(clientUserId)["parent_session_id"].stringOrNull()?.takeIf(UUID::matches)
  val userId =
    userIdOf(
      deviceId = sha256Hex("claude-device:$seed"),
      accountId = accountId ?: uuidFrom("claude-account:$seed"),
      sessionId = knownSessions.firstOrNull(UUID::matches) ?: uuidFrom("claude-session:$sessionId"),
    )
  return withUserId(
    if (parentSession == null) userId else userId.with("parent_session_id", JsonPrimitive(parentSession))
  )
}

private fun JsonElement.namesClaudeCode(): Boolean {
  val text = (this as? JsonObject)?.get("text").stringOrNull() ?: return false
  return IDENTITY_MARKERS.any { it in text }
}

private fun userIdOf(deviceId: String, accountId: String, sessionId: String): JsonObject =
  JsonObject(
    linkedMapOf(
      "device_id" to JsonPrimitive(deviceId),
      "account_uuid" to JsonPrimitive(accountId),
      "session_id" to JsonPrimitive(sessionId),
    )
  )

private fun JsonObject.metadata(): JsonObject = this["metadata"] as? JsonObject ?: NO_FIELDS

private fun JsonObject.withUserId(userId: JsonObject): JsonObject =
  with("metadata", metadata().with("user_id", JsonPrimitive(userId.toJsonText())))

private fun fieldsOfUserId(userId: String): JsonObject =
  userId.takeIf { it.startsWith('{') }?.let(::parsedJsonObject) ?: NO_FIELDS

private fun sessionUuid(sessionId: String, randomSessionId: String): String {
  val session = sessionId.withoutSessionPrefix()
  return when {
    session.isEmpty() -> randomSessionId
    UUID.matches(session) -> session.lowercase()
    else -> uuidFrom("session:$session")
  }
}

private fun String.withoutSessionPrefix(): String =
  (if (startsWith(SESSION_PREFIX, ignoreCase = true)) drop(SESSION_PREFIX.length) else this).trimLikeJavaScript()

private fun uuidFrom(seed: String): String {
  val hash = sha256Hex(seed)
  val variant = (hash[16].digitToInt(16) and 0x3 or 0x8).toString(16)
  return listOf(
      hash.substring(0, 8),
      hash.substring(8, 12),
      "4" + hash.substring(13, 16),
      variant + hash.substring(17, 20),
      hash.substring(20, 32),
    )
    .joinToString("-")
}
