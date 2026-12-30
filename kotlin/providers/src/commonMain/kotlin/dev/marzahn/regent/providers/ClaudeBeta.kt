package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject

internal const val CLAUDE_CODE_BETA: String = "claude-code-20250219"
internal const val OAUTH_BETA: String = "oauth-2025-04-20"
private const val REDACTED_THINKING_BETA = "redact-thinking-2026-02-12"
private const val SYSTEM_MESSAGES_BETA = "mid-conversation-system-2026-04-07"

private val READABLE_THINKING_DISPLAYS = setOf("summarized", "updates")
private val MODEL_SUFFIX = Regex("\\[[^\\]]*\\]$")
private val AGENT_MODEL = Regex("^claude-(opus|sonnet)")
private val SONNET_5 = Regex("^claude-sonnet-5($|-)")
private val MODEL_WITH_TURN_CONTROL = Regex("^claude-opus-5-[56]$|fable-5-1")

internal fun Map<String, String>.betaFlags(): List<String> =
  valueOf("anthropic-beta").split(',').map { it.trimLikeJavaScript() }.filter { it.isNotEmpty() }

internal fun ClaudeChat.betaHeader(isForClaudeCode: Boolean): String {
  val asked = clientBetaFlags()
  val inClientsOrder = if (isFromClaudeCode) withSubscriptionFlag(asked) else emptyList()
  return (inClientsOrder + flagsNeeded(asked.toSet(), isForClaudeCode) + asked).distinct().joinToString(",")
}

internal fun ClaudeChat.clientBetaFlags(): List<String> {
  val flags = clientHeaders.betaFlags()
  val asksForReadableThinking = request.thinking("display").stringOrNull() in READABLE_THINKING_DISPLAYS
  return if (isFromClaudeCode && asksForReadableThinking) flags.filterNot { it == REDACTED_THINKING_BETA } else flags
}

private fun ClaudeChat.withSubscriptionFlag(asked: List<String>): List<String> {
  if (!hasSubscriptionToken || OAUTH_BETA in asked) return asked
  val afterClaudeCode = asked.indexOf(CLAUDE_CODE_BETA) + 1
  return asked.take(afterClaudeCode) + OAUTH_BETA + asked.drop(afterClaudeCode)
}

private fun ClaudeChat.flagsNeeded(asked: Set<String>, isForClaudeCode: Boolean): List<String> {
  fun String.ifAskedOr(isNeeded: Boolean): String? = takeIf { isNeeded || it in asked }
  fun String.ifAsked(): String? = takeIf { it in asked }

  val modelId = model.lowercase().replace(MODEL_SUFFIX, "").substringAfterLast('/')
  val isAgentModel = AGENT_MODEL.containsMatchIn(modelId)
  val isClaudeCodeAgent = isForClaudeCode && isAgentModel
  val hasSystemMessages = SYSTEM_MESSAGES_BETA in asked || request.hasSystemMessageAfterUser()
  val messages = request.messages()
  val showsThinkingUpdates = request.thinking("display").stringOrNull() == "updates"
  val hasThinkingOff = request.thinking("type").stringOrNull() == "disabled"

  return listOfNotNull(
    CLAUDE_CODE_BETA,
    OAUTH_BETA.takeIf { hasSubscriptionToken },
    "context-1m-2025-08-07".ifAskedOr("[1m]" in model.lowercase()),
    "interleaved-thinking-2025-05-14",
    "thinking-token-count-2026-05-13",
    "context-management-2025-06-27",
    SYSTEM_MESSAGES_BETA.takeIf { hasSystemMessages },
    "mid-conversation-tool-changes-2026-07-01".takeIf {
      !SONNET_5.containsMatchIn(modelId) && (isClaudeCodeAgent || hasSystemMessages)
    },
    "mid-conversation-output-config-2026-07-01".ifAskedOr(messages.any { it is JsonObject && "output_config" in it }),
    "per-turn-control-2026-07-01".ifAskedOr(MODEL_WITH_TURN_CONTROL.containsMatchIn(modelId)),
    "timing-2026-09-09".ifAsked(),
    "inline-tools-2026-09-15".ifAskedOr(isClaudeCodeAgent),
    "advisor-tool-2026-03-01".ifAskedOr(isClaudeCodeAgent || request.hasTool { it.startsWith("advisor_") }),
    "advanced-tool-use-2025-11-20".ifAskedOr(isAgentModel || request.hasTool { "tool_search" in it }),
    "mid-conversation-system-clear-at-2026-08-21".ifAskedOr(
      messages.any { it.hasClearAt() || it.listedBlocks().any(JsonElement::hasClearAt) }
    ),
    "dangerous-tool-use-2026-09-03".ifAskedOr(request["safeguards"].isTruthy()),
    "effort-2025-11-24".takeIf { isAgentModel },
    "server-side-fallback-2026-06-01".ifAskedOr(request["fallbacks"].isTruthy()),
    "fallback-credit-2026-06-01".ifAskedOr(
      request["fallback_credit_token"].isTruthy() || (hasSubscriptionToken && request["fallbacks"].isTruthy())
    ),
    "structured-outputs-2025-12-15".ifAskedOr(request.hasStructuredOutput()),
    "thinking-binding-controls-2026-08-01".ifAskedOr(request.thinking("block_binding").isTruthy()),
    "thinking-display-updates-2026-08-18".ifAskedOr(showsThinkingUpdates).takeUnless { hasThinkingOff },
    "thinking-resumption-2026-07-17".ifAsked(),
    "fast-mode-2026-02-01".ifAskedOr(request["speed"].stringOrNull() == "fast"),
    "afk-mode-2026-01-31".ifAsked(),
    "extended-cache-ttl-2025-04-11".ifAskedOr(hasSubscriptionToken || request.hasOneHourCacheMarker()),
    "prompt-caching-evict-2026-05-12".ifAskedOr(request["evict_on_complete"].isTruthy()),
    "cache-diagnosis-2026-04-07".ifAskedOr(request["diagnostics"].isTruthy()),
  )
}

private fun JsonObject.messages(): List<JsonElement> = (this["messages"] as? JsonArray).orEmpty()

private fun JsonObject.thinking(field: String): JsonElement? = (this["thinking"] as? JsonObject)?.get(field)

private fun JsonObject.hasSystemMessageAfterUser(): Boolean =
  messages().dropWhile { it.roleOrNull() != "user" }.any { it.roleOrNull() == "system" }

private fun JsonElement.hasClearAt(): Boolean =
  this is JsonObject && this["clear_at"].let { it != null && it !is JsonNull }

private fun JsonObject.hasTool(matches: (String) -> Boolean): Boolean =
  (this["tools"] as? JsonArray).orEmpty().filterIsInstance<JsonObject>().any { tool ->
    listOf("type", "name").any { matches(tool[it].toJavaScriptText().lowercase()) }
  }

private fun JsonObject.hasStructuredOutput(): Boolean {
  val format = (this["output_config"] as? JsonObject)?.get("format")
  val chatFormat = this["response_format"]
  return format.typeOrNull() == "json_schema" || chatFormat is JsonObject || chatFormat is JsonArray
}
