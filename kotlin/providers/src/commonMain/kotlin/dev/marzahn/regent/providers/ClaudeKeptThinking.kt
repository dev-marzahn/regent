package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject

public class KeptClaudeThinking(public val toolUseId: String, public val blocks: List<JsonObject>)

public class ClaudeThinkingMemory(
  public val knownSignatures: Set<String>,
  public val replyByToolUseId: Map<String, List<KeptClaudeThinking>>,
)

internal class CompletedTurn(val turn: JsonObject, val restored: List<KeptClaudeThinking>)

internal fun JsonObject.withKeptThinking(replyByToolUseId: Map<String, List<KeptClaudeThinking>>): CompletedTurn {
  val blocks = listedBlocks()
  val calls = blocks.mapNotNull { it.toolUseId() }.toSet()
  val reply = calls.firstNotNullOfOrNull { replyByToolUseId[it] }.orEmpty()
  val kept = reply.filter { it.blocks.isNotEmpty() && it.toolUseId in calls }
  val keptIdentities = kept.flatMap { it.blocks }.map { it.thinkingIdentity() }.toSet()
  if (blocks.map { it.thinkingIdentity() }.containsAll(keptIdentities)) return CompletedTurn(this, emptyList())

  val others = blocks.filterNot { it.thinkingIdentity() in keptIdentities }
  val completed = others.withThinkingBeforeEachCall(kept.associate { it.toolUseId to it.blocks })
  return CompletedTurn(with("content", JsonArray(completed)), kept)
}

private fun List<JsonElement>.withThinkingBeforeEachCall(
  thinkingByCall: Map<String, List<JsonObject>>
): List<JsonElement> {
  val completed = mutableListOf<JsonElement>()
  var stepStart = 0
  for (block in this) {
    if (block.typeOrNull() == "tool_use") {
      completed.addAll(stepStart, thinkingByCall[block.toolUseId()].orEmpty())
      stepStart = completed.size + 1
    }
    completed += block
  }
  return completed
}

private fun JsonElement.toolUseId(): String? =
  if (typeOrNull() == "tool_use") (this as JsonObject)["id"].stringOrNull() else null

private fun JsonElement.thinkingIdentity(): Pair<String?, String>? =
  if (isThinking()) typeOrNull() to (this as JsonObject).thinkingSignature() else null
