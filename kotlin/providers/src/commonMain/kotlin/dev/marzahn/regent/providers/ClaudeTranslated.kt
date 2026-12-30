package dev.marzahn.regent.providers

import kotlin.math.max
import kotlin.math.min
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val TOKENS_BESIDE_THINKING = 1024.0
private val EFFORTS_ABOVE_HIGH = setOf("xhigh", "max")
private val TOOL_FIELDS_BY_FUNCTION_FIELD =
  mapOf("name" to "name", "description" to "description", "parameters" to "input_schema")

public class ClaudeModelLimits(
  public val maxOutput: Int,
  public val thinkingOffType: String?,
  public val forcedToolChoice: Boolean,
)

public class PreparedClaudeRequest(
  public val request: JsonObject,
  public val restoredThinking: List<KeptClaudeThinking>,
  public val unknownSignaturePrefixes: Set<String>,
)

public fun prepareTranslatedClaudeRequest(
  request: JsonObject,
  provider: String,
  limits: ClaudeModelLimits,
  memory: ClaudeThinkingMemory,
): PreparedClaudeRequest {
  val asksForAutomaticCaching = request.isCacheMarked()
  val fitted =
    (if (asksForAutomaticCaching) request.withoutAnyCacheMarker() else request)
      .withThinkingOffAs(limits.thinkingOffType)
      .withToolChoiceWithin(limits)
      .withTokensWithin(limits.maxOutput.toDouble())
      .withSystemInList()
  val messages = fitted["messages"] as? JsonArray
  val cleaned = cleanTranslatedMessages(messages.orEmpty(), provider, fitted["thinking"].typeOrNull(), memory)
  val withMessages = if (messages == null) fitted else fitted.with("messages", JsonArray(cleaned.messages))
  val withTools = if (provider == CLAUDE_CODE) withMessages else withMessages.withOnlyCustomTools()
  return PreparedClaudeRequest(
    request = withTools.withoutChoiceAmongNoTools().withTranslatedCacheMarkers(asksForAutomaticCaching),
    restoredThinking = cleaned.restoredThinking,
    unknownSignaturePrefixes = cleaned.unknownSignaturePrefixes,
  )
}

private fun JsonObject.withThinkingOffAs(type: String?): JsonObject {
  if (type == null || this["thinking"].typeOrNull() != "disabled") return this
  val request = with("thinking", JsonObject(mapOf("type" to JsonPrimitive(type))))
  val outputConfig = this["output_config"] as? JsonObject ?: return request
  if (outputConfig["effort"].stringOrNull() !in EFFORTS_ABOVE_HIGH) return request
  return request.with("output_config", outputConfig.with("effort", JsonPrimitive("high")))
}

private fun JsonObject.withToolChoiceWithin(limits: ClaudeModelLimits): JsonObject {
  val choice = this["tool_choice"]
  if (limits.forcedToolChoice || choice.typeOrNull() !in FORCED_TOOL_CHOICES) return this
  return with("tool_choice", automaticChoiceLike(choice))
}

private fun JsonObject.withTokensWithin(ceiling: Double): JsonObject {
  val asked = this["max_tokens"].tokensOrNull() ?: return this
  val capped = if (asked > ceiling) with("max_tokens", JsonPrimitive(ceiling)) else this
  val thinking = this["thinking"] as? JsonObject ?: return capped
  val budget = thinking["budget_tokens"].tokensOrNull() ?: return capped
  if (budget < min(asked, ceiling) || thinking.typeOrNull() != "enabled") return capped

  val maxTokens = min(budget + TOKENS_BESIDE_THINKING, ceiling)
  val raised = capped.with("max_tokens", JsonPrimitive(maxTokens))
  if (budget < maxTokens) return raised
  val fittingBudget = max(TOKENS_BESIDE_THINKING, maxTokens - TOKENS_BESIDE_THINKING)
  return raised.with("thinking", thinking.with("budget_tokens", JsonPrimitive(fittingBudget)))
}

private fun JsonElement?.tokensOrNull(): Double? =
  (this as? JsonPrimitive)?.content?.toDoubleOrNull()?.takeIf { it != 0.0 }

private fun JsonObject.withSystemInList(): JsonObject {
  val system = this["system"].stringOrNull() ?: return this
  return if (system.trimLikeJavaScript().isEmpty()) this else with("system", JsonArray(listOf(textBlock(system))))
}

private fun JsonObject.withOnlyCustomTools(): JsonObject {
  val declared = this["tools"] as? JsonArray ?: return this
  val custom = declared.filter { it !is JsonObject || it.isCustomTool() }.mapObjects { it.asUntypedTool() }
  val choice = this["tool_choice"]
  val losesChosenTool = choice.forcesOneOf(declared) && !choice.forcesOneOf(custom)
  return with("tools", JsonArray(custom)).let { if (losesChosenTool) it.without("tool_choice") else it }
}

private fun JsonObject.isCustomTool(): Boolean {
  val type = this["type"]
  return type in JAVASCRIPT_FALSY ||
    type.stringOrNull() == "function" ||
    (type.stringOrNull() == "custom" && this["name"].stringOrNull() != null)
}

private fun JsonObject.asUntypedTool(): JsonObject {
  val function = this["function"]
  if (function in JAVASCRIPT_FALSY) return without("type")
  val declared = function as? JsonObject
  return JsonObject(
    TOOL_FIELDS_BY_FUNCTION_FIELD.entries.mapNotNull { (from, to) -> declared?.get(from)?.let { to to it } }.toMap()
  )
}

private fun JsonElement?.forcesOneOf(tools: List<JsonElement>): Boolean =
  this is JsonObject && typeOrNull() == "tool" && tools.any { it is JsonObject && it["name"] == this["name"] }

private fun JsonObject.withoutChoiceAmongNoTools(): JsonObject {
  val tools = this["tools"] as? JsonArray
  return when {
    !tools.isNullOrEmpty() -> this
    tools != null -> without("tools").without("tool_choice")
    this["tool_choice"].typeOrNull() == "none" -> without("tool_choice")
    else -> this
  }
}
