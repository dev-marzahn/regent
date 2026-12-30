package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.doubleOrNull

private const val LOWEST_TOP_P_WITH_THINKING = 0.95
private val ACTIVE_THINKING = setOf("enabled", "adaptive")
private val FORCED_TOOL_CHOICES = setOf("any", "tool")

public fun cleanClaudeParameters(
  request: JsonObject,
  forcedToolChoice: Boolean,
  thinkingCanDisable: Boolean,
): JsonObject = request.withAllowedToolChoice(forcedToolChoice, thinkingCanDisable).withAllowedSampling()

private fun JsonObject.withAllowedToolChoice(forcedToolChoice: Boolean, thinkingCanDisable: Boolean): JsonObject =
  when {
    !forcesATool() || (forcedToolChoice && !isThinking()) -> this
    forcedToolChoice && thinkingCanDisable -> without("thinking").withoutEffort()
    else -> with("tool_choice", automaticChoiceLike(this["tool_choice"]))
  }

private fun JsonObject.withAllowedSampling(): JsonObject {
  val refusesTopP = "temperature" in this || (isThinking() && !hasHighTopP())
  return without("top_k").let { if (refusesTopP) it.without("top_p") else it }
}

private fun JsonObject.forcesATool(): Boolean {
  val choice = this["tool_choice"]
  return choice.stringOrNull() == "any" || choice.typeOrNull() in FORCED_TOOL_CHOICES
}

private fun JsonObject.isThinking(): Boolean = this["thinking"].typeOrNull() in ACTIVE_THINKING

private fun JsonObject.hasHighTopP(): Boolean {
  val topP = (this["top_p"] as? JsonPrimitive)?.takeUnless { it.isString }?.doubleOrNull
  return topP != null && topP >= LOWEST_TOP_P_WITH_THINKING
}

private fun automaticChoiceLike(choice: JsonElement?): JsonObject =
  JsonObject(
    mapOf("type" to JsonPrimitive("auto")) +
      (choice as? JsonObject).orEmpty().filterKeys { it == "disable_parallel_tool_use" }
  )

private fun JsonObject.withoutEffort(): JsonObject {
  val outputConfig = this["output_config"] as? JsonObject ?: return this
  val withoutEffort = outputConfig.without("effort")
  return when {
    withoutEffort === outputConfig -> this
    withoutEffort.isEmpty() -> without("output_config")
    else -> with("output_config", withoutEffort)
  }
}

private fun JsonElement?.typeOrNull(): String? = (this as? JsonObject)?.get("type").stringOrNull()
