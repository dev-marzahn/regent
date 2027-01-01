@file:OptIn(ExperimentalJsCollectionsApi::class, ExperimentalJsExport::class)

package dev.marzahn.regent.providers

import kotlin.js.collections.JsReadonlyMap
import kotlin.js.collections.toMap
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

@JsExport
public external interface ClaudeRequest {
  public val tools: Array<ClaudeTool>?

  @JsName("tool_choice")
  public val toolChoice: ClaudeToolChoice?
  public val messages: Array<ClaudeMessage>?
  public val system: Any?
  public val metadata: Any?
}

@JsExport
public external interface ClaudeTool {
  public val type: String?
  public val name: String?
}

@JsExport
public external interface ClaudeToolChoice {
  public val type: String?
  public val name: String?
}

@JsExport
public external interface ClaudeMessage {
  public val role: String?
  public val content: Any?
}

@JsExport
public external interface ClaudeReply {
  public val content: Array<ClaudeContentBlock>?
}

@JsExport
public external interface ClaudeStreamChunk {
  public val type: String?

  @JsName("content_block")
  public val contentBlock: ClaudeContentBlock?
}

@JsExport
public external interface ClaudeContentBlock {
  public val type: String?
  public val name: String?
}

@JsExport
public class RenamedClaudeRequest(
  public val request: ClaudeRequest,
  public val originalNames: JsReadonlyMap<String, String>,
)

@JsExport
public external interface ClaudeModelCapabilities {
  public val forcedToolChoice: Boolean?
  public val thinkingCanDisable: Boolean?
  public val thinkingOffType: String?
  public val maxOutput: Int
}

@JsExport
@JsName("KeptClaudeThinking")
public external interface JsKeptClaudeThinking {
  public val toolUseId: String
  public val blocks: Array<ClaudeContentBlock>
}

@JsExport
@JsName("PreparedClaudeRequest")
public class JsPreparedClaudeRequest(
  public val request: ClaudeRequest,
  public val restoredThinking: Array<JsKeptClaudeThinking>,
  public val unknownSignaturePrefixes: Array<String>,
)

@JsExport
@JsName("CleanedClaudeRequest")
public class JsCleanedClaudeRequest(
  public val request: ClaudeRequest,
  public val unknownSignaturePrefixes: Array<String>,
)

@JsExport
@JsName("ClaudeHttpRequest")
public class JsClaudeHttpRequest(
  public val method: String,
  public val url: String,
  public val headers: JsReadonlyMap<String, String>,
  private val readBody: () -> String?,
) {
  public fun body(): String? = readBody()
}

@JsExport
@JsName("ClaudeTokens")
public external interface JsClaudeTokens {
  public val accessToken: String?
  public val refreshToken: String?
  public val expiresIn: Double?
  public val scope: String?
}

@JsExport
@JsName("ClaudeChat")
public external interface JsClaudeChat {
  public val model: String
  public val request: ClaudeRequest?
  public val clientHeaders: Any?
  public val hasSubscriptionToken: Boolean
}

@JsExport
@JsName("renameClaudeTools")
public fun renameJsClaudeTools(request: ClaudeRequest): RenamedClaudeRequest {
  if (!isNonEmptyList(request.tools)) {
    return RenamedClaudeRequest(request, emptyMap<String, String>().asJsReadonlyMapView())
  }
  val renamed = renameClaudeTools(jsonObjectOf(request))
  return RenamedClaudeRequest(
    request = renamed.request.toJs().unsafeCast<ClaudeRequest>(),
    originalNames = renamed.originalNames.asJsReadonlyMapView(),
  )
}

@JsExport
@JsName("restoreClaudeToolNames")
public fun restoreJsClaudeToolNames(
  reply: ClaudeReply?,
  originalNames: JsReadonlyMap<String, String>?,
): ClaudeReply? {
  if (reply == null || !isNonEmptyList(reply.content)) return reply
  return restoreClaudeToolNames(jsonObjectOf(reply), originalNames?.toMap().orEmpty())
    .toJs()
    .unsafeCast<ClaudeReply>()
}

@JsExport
@JsName("restoreClaudeToolNameInChunk")
public fun restoreJsClaudeToolNameInChunk(
  chunk: ClaudeStreamChunk?,
  originalNames: JsReadonlyMap<String, String>?,
): ClaudeStreamChunk? {
  if (chunk?.contentBlock?.name == null) return chunk
  val received = jsonObjectOf(chunk)
  val restored = restoreClaudeToolNameInChunk(received, originalNames?.toMap().orEmpty())
  return if (restored === received) chunk else restored.toJs().unsafeCast<ClaudeStreamChunk>()
}

@JsExport
@JsName("hasClaudeBillingHeader")
public fun hasJsClaudeBillingHeader(request: ClaudeRequest?): Boolean =
  request != null && hasClaudeBillingHeader(jsonViewOf(request))

@JsExport
@JsName("withoutClaudeBillingHeader")
public fun withoutJsClaudeBillingHeader(request: ClaudeRequest): ClaudeRequest =
  withoutClaudeBillingHeader(jsonObjectOf(request)).toJs().unsafeCast<ClaudeRequest>()

@JsExport
@JsName("withoutClaudeBillingLines")
public fun withoutJsClaudeBillingLines(text: Any?): String =
  (text as? String)?.let(::withoutClaudeBillingLines).orEmpty()

@JsExport
@JsName("withClaudeBillingHeader")
public fun withJsClaudeBillingHeader(
  request: ClaudeRequest,
  cliVersion: String,
  entrypoint: String,
): ClaudeRequest =
  withClaudeBillingHeader(jsonObjectOf(request), cliVersion, entrypoint).toJs().unsafeCast<ClaudeRequest>()

@JsExport
@JsName("signClaudeRequest")
public fun signJsClaudeRequest(request: ClaudeRequest, cliVersion: String, entrypoint: String): ClaudeRequest =
  signClaudeRequest(jsonObjectOf(request), cliVersion, entrypoint).toJs().unsafeCast<ClaudeRequest>()

@JsExport
@JsName("cleanClaudeParameters")
public fun cleanJsClaudeParameters(request: ClaudeRequest, capabilities: ClaudeModelCapabilities): ClaudeRequest {
  val received = jsonObjectOf(request)
  val cleaned =
    cleanClaudeParameters(
      received,
      forcedToolChoice = capabilities.forcedToolChoice != false,
      thinkingCanDisable = capabilities.thinkingCanDisable != false,
    )
  return if (cleaned === received) request else cleaned.toJs().unsafeCast<ClaudeRequest>()
}

@JsExport
@JsName("cleanClaudeMessages")
public fun cleanJsClaudeMessages(
  request: ClaudeRequest,
  provider: String,
  knownSignatures: Array<String>,
  reachesAnthropic: Boolean = false,
): JsCleanedClaudeRequest {
  val cleaned = cleanClaudeMessages(jsonObjectOf(request), provider, knownSignatures.toSet(), reachesAnthropic)
  return JsCleanedClaudeRequest(
    request = cleaned.request.toJs().unsafeCast<ClaudeRequest>(),
    unknownSignaturePrefixes = cleaned.unknownSignaturePrefixes.toTypedArray(),
  )
}

@JsExport
@JsName("prepareTranslatedClaudeRequest")
public fun prepareJsTranslatedClaudeRequest(
  request: ClaudeRequest,
  provider: String,
  capabilities: ClaudeModelCapabilities,
  knownSignatures: Array<String>,
  replyByToolUseId: JsReadonlyMap<String, Array<JsKeptClaudeThinking>>,
): JsPreparedClaudeRequest {
  val limits =
    ClaudeModelLimits(capabilities.maxOutput, capabilities.thinkingOffType, capabilities.forcedToolChoice != false)
  val sentReplies = replyByToolUseId.toMap()
  val keptReplies = sentReplies.values.distinct().associateWith { it.map(::keptClaudeThinkingOf) }
  val replies = sentReplies.mapValues { (_, reply) -> keptReplies.getValue(reply) }
  val prepared =
    prepareTranslatedClaudeRequest(
      jsonObjectOf(request),
      provider,
      limits,
      ClaudeThinkingMemory(knownSignatures.toSet(), replies),
    )
  return JsPreparedClaudeRequest(
    request = prepared.request.toJs().unsafeCast<ClaudeRequest>(),
    restoredThinking = prepared.restoredThinking.map { it.toJs() }.toTypedArray(),
    unknownSignaturePrefixes = prepared.unknownSignaturePrefixes.toTypedArray(),
  )
}

private fun keptClaudeThinkingOf(kept: JsKeptClaudeThinking): KeptClaudeThinking =
  KeptClaudeThinking(kept.toolUseId, kept.blocks.map { jsonObjectOf(it) })

private fun KeptClaudeThinking.toJs(): JsKeptClaudeThinking =
  JsonObject(mapOf("toolUseId" to JsonPrimitive(toolUseId), "blocks" to JsonArray(blocks)))
    .toJs()
    .unsafeCast<JsKeptClaudeThinking>()

@JsExport
@JsName("markClaudeCache")
public fun markJsClaudeCache(request: ClaudeRequest, asksForOneHour: Boolean): ClaudeRequest =
  markClaudeCache(jsonObjectOf(request), asksForOneHour).toJs().unsafeCast<ClaudeRequest>()

@JsExport
@JsName("isClaudeSubscriptionToken")
public fun isJsClaudeSubscriptionToken(token: String?): Boolean = token != null && isClaudeSubscriptionToken(token)

@JsExport
@JsName("withClaudeIdentity")
public fun withJsClaudeIdentity(
  request: ClaudeRequest,
  connectionSeed: String,
  accountId: String?,
  sessionId: String,
): ClaudeRequest =
  withClaudeIdentity(jsonObjectOf(request), connectionSeed, accountId, sessionId).toJs().unsafeCast<ClaudeRequest>()

@JsExport
@JsName("withMissingClaudeUserId")
public fun withJsMissingClaudeUserId(
  request: ClaudeRequest,
  token: String,
  sessionId: String?,
  randomSessionId: String,
): ClaudeRequest =
  withMissingClaudeUserId(jsonObjectOf(request), token, sessionId.orEmpty(), randomSessionId)
    .toJs()
    .unsafeCast<ClaudeRequest>()

@JsExport
@JsName("claudeCodeHeaders")
public fun claudeCodeJsHeaders(chat: JsClaudeChat, platform: String, arch: String): JsReadonlyMap<String, String> =
  claudeCodeHeaders(claudeChatOf(chat), ClaudeHost(platform, arch)).asJsReadonlyMapView()

@JsExport
@JsName("customAnthropicHeaders")
public fun customAnthropicJsHeaders(chat: JsClaudeChat, reachesAnthropic: Boolean): JsReadonlyMap<String, String> =
  customAnthropicHeaders(claudeChatOf(chat), reachesAnthropic).asJsReadonlyMapView()

@JsExport
@JsName("clientBetaFlags")
public fun clientJsBetaFlags(chat: JsClaudeChat): Array<String> =
  claudeChatOf(chat).clientBetaFlags().toTypedArray()

private fun claudeChatOf(chat: JsClaudeChat): ClaudeChat =
  ClaudeChat(
    model = chat.model,
    request = viewOrEmpty(chat.request),
    clientHeaders =
      viewOrEmpty(chat.clientHeaders).mapValues { (_, value) -> value.stringOrNull().orEmpty() },
    hasSubscriptionToken = chat.hasSubscriptionToken,
  )

private fun viewOrEmpty(value: Any?): JsonObject = value?.let(::jsonViewOf) ?: JsonObject(emptyMap())

@JsExport
@JsName("isClaudeCliVersion")
public fun isJsClaudeCliVersion(text: String?): Boolean = text != null && isClaudeCliVersion(text)

@JsExport
@JsName("claudeCliVersionRequest")
public fun claudeJsCliVersionRequest(): JsClaudeHttpRequest = claudeCliVersionRequest().toJs()

@JsExport
@JsName("claudeCliVersionIn")
public fun claudeCliVersionInJs(release: Any?, oldest: String): String? =
  claudeCliVersionIn(viewOrEmpty(release), oldest)

@JsExport
@JsName("withClaudeCliVersion")
public fun withJsClaudeCliVersion(headerValue: String, cliVersion: String): String =
  withClaudeCliVersion(headerValue, cliVersion)

@JsExport
@JsName("claudeProfileRequest")
public fun claudeJsProfileRequest(accessToken: String?, cliVersion: String, entrypoint: String): JsClaudeHttpRequest? =
  claudeProfileRequest(accessToken.orEmpty(), cliVersion, entrypoint)?.toJs()

private fun ClaudeHttpRequest.toJs(): JsClaudeHttpRequest {
  val headers = buildMap { forEachHeader { name, value -> put(name, value) } }
  return JsClaudeHttpRequest(method, url, headers.asJsReadonlyMapView(), readBody = { body() })
}

@JsExport
@JsName("claudeAuthorizeUrl")
public fun claudeJsAuthorizeUrl(redirectUri: String, state: String, codeChallenge: String): String =
  claudeAuthorizeUrl(redirectUri, state, codeChallenge)

@JsExport
@JsName("claudeTokenExchangeRequest")
public fun claudeJsTokenExchangeRequest(
  pastedCode: String,
  redirectUri: String,
  codeVerifier: String,
  state: String?,
): JsClaudeHttpRequest = claudeTokenExchangeRequest(pastedCode, redirectUri, codeVerifier, state).toJs()

@JsExport
@JsName("claudeTokenRefreshRequest")
public fun claudeJsTokenRefreshRequest(refreshToken: String): JsClaudeHttpRequest =
  claudeTokenRefreshRequest(refreshToken).toJs()

@JsExport
@JsName("claudeTokensIn")
public fun claudeTokensInJs(reply: Any?): JsClaudeTokens? = claudeTokensIn(jsonElementViewOf(reply))?.toJs()

@JsExport
@JsName("refreshedClaudeTokensIn")
public fun refreshedClaudeTokensInJs(reply: Any?, refreshToken: String): JsClaudeTokens =
  refreshedClaudeTokensIn(jsonElementViewOf(reply), refreshToken).toJs()

private fun ClaudeTokens.toJs(): JsClaudeTokens {
  val fields =
    mapOf(
      "accessToken" to JsonPrimitive(accessToken),
      "refreshToken" to JsonPrimitive(refreshToken),
      "expiresIn" to JsonPrimitive(expiresIn),
      "scope" to JsonPrimitive(scope),
    )
  return JsonObject(fields.filterValues { it != JsonNull }).toJs().unsafeCast<JsClaudeTokens>()
}

@JsExport
@JsName("claudeAccountIdIn")
public fun claudeAccountIdInJs(profile: Any?): String? = profile?.let { claudeAccountIdIn(jsonObjectOf(it)) }

private fun isNonEmptyList(value: Any?): Boolean = value is Array<*> && value.isNotEmpty()
