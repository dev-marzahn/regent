package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private val BLOCKS_ALLOWED_AFTER_TOOL_USE = setOf("tool_use", "thinking", "redacted_thinking")
private val CONTENT_BESIDE_TEXT = setOf("tool_use", "tool_result", "image", "document", "container_upload")

internal class CleanedMessages(
  val messages: List<JsonObject>,
  val restoredThinking: List<KeptClaudeThinking>,
  val unknownSignaturePrefixes: Set<String>,
)

internal fun cleanTranslatedMessages(
  messages: List<JsonElement>,
  provider: String,
  thinking: String?,
  memory: ClaudeThinkingMemory,
): CleanedMessages {
  val isClaudeCode = provider == CLAUDE_CODE
  val isClaudes = { block: JsonObject -> block.isSignedByClaude(memory.knownSignatures) }
  val received = messages.mapObjects { it.withContentInList() }
  val ordered = received.withoutEmptyTurns(isClaudes).inToolOrder()
  val turns = ordered + userTurnMissingFrom(ordered, received)

  val replies = if (isClaudeCode && thinking in ACTIVE_THINKING) memory.replyByToolUseId else emptyMap()
  val completed =
    turns.map { turn ->
      when {
        !turn.isReply() -> CompletedTurn(turn, emptyList())
        isClaudeCode -> turn.withBlocksWhere { !it.isThinking() || isClaudes(it) }.withKeptThinking(replies)
        else -> CompletedTurn(turn.withThinkingSignedAnew(isClaudes), emptyList())
      }
    }
  val needsThinking = thinking == "enabled" && turns.lastOrNull().roleOrNull() == "user"
  return CleanedMessages(
    messages =
      completed.map { if (needsThinking && it.turn.isReply()) it.turn.withThinkingBeforeTools() else it.turn },
    restoredThinking = completed.asReversed().flatMap { it.restored },
    unknownSignaturePrefixes =
      received.filter { it.isReply() }.signaturePrefixes { !isClaudes(it) && (isClaudeCode || it.isRedacted()) },
  )
}

private fun List<JsonElement>.withoutEmptyTurns(isClaudes: (JsonObject) -> Boolean): List<JsonObject> =
  mapIndexedNotNull { index, turn ->
    val isPrefill = index == lastIndex && turn.isReply()
    when {
      turn !is JsonObject -> null
      isPrefill || turn.hasContent() -> turn
      turn.isReply() && turn.listedBlocks().any { it is JsonObject && it.isRedacted() && isClaudes(it) } ->
        turn.with("content", JsonArray(turn.listedBlocks().filter { it.isThinking() }))
      else -> null
    }
  }

private fun JsonObject.hasContent(): Boolean =
  blocksIn(this["content"]).any { block ->
    if (block.typeOrNull() == "text") !block.isBlankText() else block.typeOrNull() in CONTENT_BESIDE_TEXT
  }

private fun List<JsonObject>.inToolOrder(): List<JsonObject> {
  if (size <= 1) return this
  val runs = mutableListOf<List<JsonObject>>()
  for (turn in map { if (it.isReply()) it.withoutTextAfterToolUse() else it }) {
    val run = runs.lastOrNull()?.takeIf { it.first()["role"] == turn["role"] }
    if (run == null) runs += listOf(turn) else runs[runs.lastIndex] = run + turn
  }
  return runs.map(::mergedTurn)
}

private fun JsonObject.withoutTextAfterToolUse(): JsonObject {
  val blocks = this["content"] as? JsonArray ?: return this
  val untilToolUse = blocks.takeWhile { it.typeOrNull() != "tool_use" }
  val fromToolUse = blocks.drop(untilToolUse.size).filter { it.typeOrNull() in BLOCKS_ALLOWED_AFTER_TOOL_USE }
  return with("content", JsonArray(untilToolUse + fromToolUse))
}

private fun mergedTurn(run: List<JsonObject>): JsonObject {
  val blocks = run.flatMap { it["content"] as? JsonArray ?: listOf(it.contentAsText()) }
  val (results, others) = blocks.partition { it.typeOrNull() == "tool_result" }
  val content = if (run.size == 1) blocks else results + others
  return JsonObject(run.first().filterKeys { it == "role" } + ("content" to JsonArray(content)))
}

private fun JsonObject.contentAsText(): JsonObject =
  JsonObject(mapOf("type" to JsonPrimitive("text")) + this["content"]?.let { mapOf("text" to it) }.orEmpty())

private fun JsonObject.withThinkingSignedAnew(isClaudes: (JsonObject) -> Boolean): JsonObject =
  withBlocksWhere { if (it.isRedacted()) isClaudes(it) else !it.isBlankThinking() }
    .withEach("content") { if (it.typeOrNull() == "thinking") it.withPlaceholderSignature() else it }
