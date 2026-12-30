package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonObject

private const val CLAUDE_CODE_APP = "cli"
private val CLAUDE_CODE_ENTRYPOINTS = setOf("cli", "sdk-cli", "sdk-ts", "claude-vscode")
private val CLAUDE_CODE_USER_AGENT =
  Regex("claude-cli/\\d+\\.\\d+\\.\\d+\\s+\\(external,\\s*([^,)]+)", RegexOption.IGNORE_CASE)

internal class ClaudeChat(
  val model: String,
  val request: JsonObject,
  val clientHeaders: Map<String, String>,
  val hasSubscriptionToken: Boolean,
) {
  val isFromClaudeCode: Boolean = isFromClaudeCode(request, clientHeaders)
}

public fun isFromClaudeCode(request: JsonObject, clientHeaders: Map<String, String>): Boolean {
  val app = clientHeaders.valueOf("x-app").trimLikeJavaScript()
  val userAgent = CLAUDE_CODE_USER_AGENT.find(clientHeaders.valueOf("user-agent"))
  val entrypoint = userAgent?.groupValues?.last()?.trimLikeJavaScript()
  if (!app.equals(CLAUDE_CODE_APP, ignoreCase = true) || entrypoint !in CLAUDE_CODE_ENTRYPOINTS) return false
  return hasClaudeBillingHeader(request) ||
    (CLAUDE_CODE_BETA in clientHeaders.betaFlags() && request.claudeUserId().namesClaudeSession())
}

internal fun Map<String, String>.valueOf(header: String): String =
  entries.firstOrNull { (name) -> name.equals(header, ignoreCase = true) }?.value.orEmpty()
