package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonObject

private const val LATEST_RELEASE_URL = "https://registry.npmjs.org/@anthropic-ai/claude-code/latest"
private const val VERSION_PATTERN = "\\d+\\.\\d+\\.\\d+"
private val VERSION = Regex(VERSION_PATTERN)
private val VERSION_IN_HEADER = Regex("claude-cli/$VERSION_PATTERN")

public fun isClaudeCliVersion(text: String): Boolean = VERSION.matches(text)

public fun claudeCliVersionRequest(): ClaudeHttpRequest =
  ClaudeHttpRequest(method = "GET", url = LATEST_RELEASE_URL, headers = mapOf("Accept" to "application/json"))

public fun claudeCliVersionIn(release: JsonObject, oldest: String): String? =
  release["version"].stringOrNull()?.takeIf(::isClaudeCliVersion)?.let { maxOf(it, oldest, BY_RELEASE_ORDER) }

public fun withClaudeCliVersion(headerValue: String, cliVersion: String): String =
  headerValue.replace(VERSION_IN_HEADER) { "claude-cli/$cliVersion" }

private val BY_RELEASE_ORDER = Comparator<String> { one, other ->
  one.numbers().zip(other.numbers(), Double::compareTo).firstOrNull { it != 0 } ?: 0
}

private fun String.numbers(): List<Double> = split('.').map(String::toDouble)
