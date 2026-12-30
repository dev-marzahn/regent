package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonObject

public fun claudeChatRequest(
  accessToken: String,
  model: String,
  request: JsonObject,
  clientHeaders: Map<String, String>,
  host: ClaudeHost,
  cliVersion: String,
): ClaudeHttpRequest? {
  if (!isClaudeSubscriptionToken(accessToken)) return null
  val claudeCode = providerCatalog.single { it.id == "claude" }
  val chat = ClaudeChat(model, request, clientHeaders, hasSubscriptionToken = true)
  val headers =
    mapOf("Content-Type" to "application/json") +
      claudeCode.headers.mapValues { (_, value) -> withClaudeCliVersion(value, cliVersion) } +
      (claudeCode.credential.name to claudeCode.credential.prefix + accessToken) +
      claudeCodeHeaders(chat, host)
  return ClaudeHttpRequest(method = "POST", url = claudeCode.url, headers = headers)
}
