@file:OptIn(ExperimentalJsCollectionsApi::class, ExperimentalJsExport::class)

package dev.marzahn.regent.providers

import kotlin.js.collections.JsReadonlyMap
import kotlin.js.collections.toMap

@JsExport
public external interface ClaudeRequest {
  public val tools: Array<ClaudeTool>?

  @JsName("tool_choice")
  public val toolChoice: ClaudeToolChoice?
  public val messages: Array<ClaudeMessage>?
  public val system: Any?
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
public fun hasJsClaudeBillingHeader(request: ClaudeRequest?): Boolean {
  if (request == null) return false
  return hasClaudeBillingHeader(jsonObjectOf(request, fields = FIELDS_FOR_BILLING_TEXT))
}

@JsExport
@JsName("withoutClaudeBillingHeader")
public fun withoutJsClaudeBillingHeader(request: ClaudeRequest): ClaudeRequest {
  if (!hasJsClaudeBillingHeader(request)) return request
  return withoutClaudeBillingHeader(jsonObjectOf(request)).toJs().unsafeCast<ClaudeRequest>()
}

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

private fun isNonEmptyList(value: Any?): Boolean = value is Array<*> && value.isNotEmpty()
