package dev.marzahn.regent.providers

private val REPLY_HEADERS = mapOf("Accept" to "application/json", "Accept-Encoding" to "gzip, deflate, br, zstd")
private val HEADERS_KEPT_FROM_CLAUDE_CODE =
  listOf("x-client-request-id", "x-claude-code-agent-id", "x-claude-code-parent-agent-id")

private val STAINLESS_OS =
  mapOf("darwin" to "MacOS", "win32" to "Windows", "linux" to "Linux", "freebsd" to "FreeBSD")
private val STAINLESS_ARCH = mapOf("x64" to "x64", "arm64" to "arm64", "ia32" to "x86")

public class ClaudeHost(public val platform: String, public val arch: String)

internal fun claudeCodeHeaders(chat: ClaudeChat, host: ClaudeHost): Map<String, String> = buildMap {
  putAll(REPLY_HEADERS)
  put("Anthropic-Beta", chat.betaHeader(isForClaudeCode = true))
  put("X-Stainless-Arch", STAINLESS_ARCH[host.arch] ?: "other::${host.arch}")
  put("X-Stainless-Os", STAINLESS_OS[host.platform] ?: "Other::${host.platform}")
  if (chat.isFromClaudeCode) putAll(chat.headersKeptFromClaudeCode())
  if (chat.hasSubscriptionToken) {
    claudeSessionIdIn(chat.request.claudeUserId())?.let { put("x-claude-code-session-id", it) }
  }
}

internal fun customAnthropicHeaders(chat: ClaudeChat, reachesAnthropic: Boolean): Map<String, String> =
  (if (reachesAnthropic) REPLY_HEADERS else emptyMap()) +
    ("Anthropic-Beta" to chat.betaHeader(isForClaudeCode = false))

private fun ClaudeChat.headersKeptFromClaudeCode(): Map<String, String> =
  HEADERS_KEPT_FROM_CLAUDE_CODE.associateWith { clientHeaders.valueOf(it) }.filterValues { it.isNotEmpty() }
