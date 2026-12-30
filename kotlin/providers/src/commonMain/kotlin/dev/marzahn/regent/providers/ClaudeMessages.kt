package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

internal const val CLAUDE_CODE: String = "claude"
private val PROVIDERS_TAKING_EMPTY_THINKING = setOf(CLAUDE_CODE, "anthropic")

private val MODEL_TAKING_SYSTEM_MESSAGES = Regex("^claude-(opus|fable|sonnet-5-5|haiku-5-5)")
private val HAIKU_VERSION =
  Regex("haiku[-._]?(\\d+)|(?<![\\d.])(\\d+)(?:[-._]\\d+)?[-._]?haiku", RegexOption.IGNORE_CASE)
private const val FIRST_HAIKU_WITH_ADAPTIVE_THINKING = 5
private val THINKING_FOR_OLD_HAIKU =
  buildJsonObject {
    put("type", "enabled")
    put("budget_tokens", 10_000)
  }

private val ANTHROPIC_SERVER_TOOL_ID = Regex("srvtoolu_[a-zA-Z0-9_]+")
private val SERVER_TOOL_RESULT = Regex("(?!mcp_).+_tool_result")

private const val SIGNATURE_PREFIX_LENGTH = 4

public class CleanedClaudeRequest(
  public val request: JsonObject,
  public val unknownSignaturePrefixes: Set<String>,
)

public fun cleanClaudeMessages(
  request: JsonObject,
  provider: String,
  knownSignatures: Set<String>,
  reachesAnthropic: Boolean = false,
): CleanedClaudeRequest {
  val fitted = request.withThinkingItsModelTakes()
  val received = request["messages"] as? JsonArray ?: return CleanedClaudeRequest(fitted, emptySet())
  val isClaudes = { block: JsonObject -> block.isSignedByClaude(knownSignatures) }
  val keepsEmptyThinking = reachesAnthropic || provider in PROVIDERS_TAKING_EMPTY_THINKING
  val isThinkingOn = fitted["thinking"].typeOrNull() == "enabled"

  val listed = received.mapObjects { it.withContentInList() }
  val keepsSystemMessages = provider == CLAUDE_CODE && request.takesSystemMessages()
  val ownTurns =
    (if (keepsSystemMessages) listed else listed.withFoldedSystemMessages()).withoutForeignServerTools()
  val cleaned =
    ownTurns
      .mapObjects { it.withoutBlankOrForeignBlocks(keepsEmptyThinking, isClaudes) }
      .mapObjects { if (isThinkingOn && it.isReply()) it.withThinkingBeforeTools() else it }
      .filterNot { it.isEmptyMessage() }
  return CleanedClaudeRequest(
    request = fitted.with("messages", JsonArray(cleaned + userTurnMissingFrom(cleaned, received))),
    unknownSignaturePrefixes = ownTurns.filter { it.isReply() }.signaturePrefixes { !isClaudes(it) },
  )
}

internal fun userTurnMissingFrom(cleaned: List<JsonElement>, received: List<JsonElement>): List<JsonObject> =
  if (cleaned.lastOrNull().isReply() && !received.lastOrNull().isReply()) listOf(userTurn("Continue."))
  else emptyList()

private fun JsonObject.withThinkingItsModelTakes(): JsonObject {
  if (takesAdaptiveThinking(modelId())) return this
  val withBudget =
    if (this["thinking"].typeOrNull() == "adaptive") with("thinking", THINKING_FOR_OLD_HAIKU) else this
  val effort = (this["output_config"] as? JsonObject)?.get("effort") ?: JsonNull
  return if (effort == JsonNull) withBudget else withBudget.withoutEffort()
}

private fun takesAdaptiveThinking(model: String): Boolean {
  if (!model.contains("haiku", ignoreCase = true)) return true
  val version = HAIKU_VERSION.find(model)?.groupValues?.drop(1)?.first { it.isNotEmpty() } ?: return false
  return version.toDouble() >= FIRST_HAIKU_WITH_ADAPTIVE_THINKING
}

private fun JsonObject.takesSystemMessages(): Boolean {
  val messages = (this["messages"] as? JsonArray).orEmpty()
  val beforeSystem = messages.takeWhile { !it.isSystemMessage() }
  return hasSystemPrompt() &&
    (this["tools"] as? JsonArray).orEmpty().isNotEmpty() &&
    beforeSystem.size < messages.size &&
    beforeSystem.any { it.roleOrNull() == "user" } &&
    MODEL_TAKING_SYSTEM_MESSAGES.containsMatchIn(modelId())
}

private fun JsonObject.hasSystemPrompt(): Boolean =
  when (val system = this["system"]) {
    is JsonArray -> system.isNotEmpty()
    else -> system.stringOrNull().orEmpty().trimLikeJavaScript().isNotEmpty()
  }

private fun JsonObject.modelId(): String = this["model"].stringOrNull().orEmpty()

private fun JsonElement.isSystemMessage(): Boolean = roleOrNull() == "system"

internal fun JsonElement?.isReply(): Boolean = roleOrNull() == "assistant"

private fun List<JsonElement>.withFoldedSystemMessages(): List<JsonElement> =
  fold(mutableListOf()) { turns, message ->
    val previous = turns.lastOrNull()
    val instruction = if (message.isSystemMessage()) message.systemText() else null
    when {
      instruction == null -> turns += message
      instruction.trimLikeJavaScript().isEmpty() -> Unit
      previous is JsonObject && previous.roleOrNull() == "user" ->
        turns[turns.lastIndex] =
          previous.with("content", JsonArray(blocksIn(previous["content"]) + textBlock(instruction)))
      else -> turns += userTurn(instruction)
    }
    turns
  }

private fun JsonElement.systemText(): String =
  blocksIn((this as? JsonObject)?.get("content")).joinToString("\n") { block ->
    block.stringOrNull()
      ?: (block as? JsonObject)?.get("text").takeUnless { it in JAVASCRIPT_FALSY }.toJavaScriptText()
  }

private fun userTurn(text: String): JsonObject =
  JsonObject(linkedMapOf("role" to JsonPrimitive("user"), "content" to JsonArray(listOf(textBlock(text)))))

private fun List<JsonElement>.withoutForeignServerTools(): List<JsonElement> {
  val foreignCallIds =
    flatMap { it.listedBlocks() }
      .filterIsInstance<JsonObject>()
      .filter { it.isForeignServerToolCall() }
      .map { it["id"] }
      .toSet()
  return mapObjects { turn ->
    turn.withBlocksWhere { block ->
      val callId = block["tool_use_id"]
      when {
        block.isServerToolResult() -> callId.isFromAnthropic()
        block.typeOrNull() == "tool_result" -> callId !in foreignCallIds
        else -> !block.isForeignServerToolCall()
      }
    }
  }
}

private fun JsonObject.isForeignServerToolCall(): Boolean =
  typeOrNull() == "server_tool_use" && !this["id"].isFromAnthropic()

private fun JsonObject.isServerToolResult(): Boolean = SERVER_TOOL_RESULT.matches(this["type"].toJavaScriptText())

private fun JsonElement?.isFromAnthropic(): Boolean = ANTHROPIC_SERVER_TOOL_ID.matches(toJavaScriptText())

private fun JsonObject.withoutBlankOrForeignBlocks(
  keepsEmptyThinking: Boolean,
  isClaudes: (JsonObject) -> Boolean,
): JsonObject =
  withBlocksWhere { block ->
    when {
      block.isBlankText() -> false
      block.isBlankThinking() -> keepsEmptyThinking && isClaudes(block)
      block.isThinking() -> !isReply() || isClaudes(block)
      else -> true
    }
  }

internal fun JsonObject.withThinkingBeforeTools(): JsonObject {
  val blocks = listedBlocks()
  val lacksThinking = blocks.none { it.isThinking() } && blocks.any { it.typeOrNull() == "tool_use" }
  return if (lacksThinking) with("content", JsonArray(listOf(THINKING_PLACEHOLDER) + blocks)) else this
}

internal fun List<JsonElement>.signaturePrefixes(where: (JsonObject) -> Boolean): Set<String> =
  flatMap { it.listedBlocks() }
    .filterIsInstance<JsonObject>()
    .filter { it.isThinking() && where(it) }
    .map { it.thinkingSignature().trimLikeJavaScript().take(SIGNATURE_PREFIX_LENGTH) }
    .filter { it.isNotEmpty() }
    .toSet()

internal fun JsonObject.isSignedByClaude(knownSignatures: Set<String>): Boolean =
  thinkingSignature().let { it in knownSignatures || isClaudeSignature(it) }

internal fun JsonObject.thinkingSignature(): String =
  this[if (isRedacted()) "data" else "signature"].stringOrNull().orEmpty()

internal fun JsonElement.isRedacted(): Boolean = typeOrNull() == "redacted_thinking"

internal fun JsonObject.withBlocksWhere(keep: (JsonObject) -> Boolean): JsonObject {
  val blocks = this["content"] as? JsonArray ?: return this
  return with("content", JsonArray(blocks.filter { it !is JsonObject || keep(it) }))
}

private fun JsonElement.isEmptyMessage(): Boolean =
  when (val content = (this as? JsonObject)?.get("content")) {
    is JsonArray -> content.isEmpty()
    else -> content.stringOrNull()?.trimLikeJavaScript()?.isEmpty() == true
  }
