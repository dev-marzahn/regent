@file:OptIn(ExperimentalJsCollectionsApi::class, ExperimentalJsExport::class)

package dev.marzahn.regent.providers

import kotlin.js.collections.JsReadonlyMap
import kotlinx.serialization.json.JsonArray

@JsExport
public external interface KiroTurn {
  public val userInputMessage: KiroUserMessage?
  public val assistantResponseMessage: KiroReply?
}

@JsExport
public external interface KiroUserMessage {
  public val content: String
  public val modelId: String?
  public val images: Array<KiroImage>?
  public val userInputMessageContext: KiroMessageContext?
}

@JsExport
public external interface KiroMessageContext {
  public val toolResults: Array<KiroToolResult>?
  public val tools: Array<KiroToolSpecification>?
}

@JsExport
public external interface KiroToolResult {
  public val toolUseId: String
  public val status: String
  public val content: Array<KiroToolResultText>
}

@JsExport
public external interface KiroToolResultText {
  public val text: String
}

@JsExport
public external interface KiroReply {
  public val content: String
  public val toolUses: Array<KiroToolCall>?
  public val reasoningContent: KiroReasoning?
}

@JsExport
public external interface KiroToolCall {
  public val toolUseId: String
  public val name: String
  public val input: Any?
}

@JsExport
public external interface KiroReasoning {
  public val reasoningText: KiroReasoningText?
  public val redactedContent: String?
}

@JsExport
public external interface KiroReasoningText {
  public val text: String
  public val signature: String
}

@JsExport
public external interface KiroImage {
  public val format: String
  public val source: KiroImageSource
}

@JsExport
public external interface KiroImageSource {
  public val bytes: String
}

@JsExport
public external interface InlineImage {
  public val mimeType: String
  public val base64: String
}

@JsExport
public external interface KiroToolSpecification {
  public val toolSpecification: KiroTool
}

@JsExport
public external interface KiroTool {
  public val name: String
  public val description: String
  public val inputSchema: KiroToolSchema
}

@JsExport
public external interface KiroToolSchema {
  public val json: Any
}

@JsExport
@JsName("KiroTools")
public class JsKiroTools internal constructor(internal val described: KiroTools) {
  public val specifications: Array<KiroToolSpecification>
    get() = described.specifications.map { it.toJs().unsafeCast<KiroToolSpecification>() }.toTypedArray()

  public val originalNames: JsReadonlyMap<String, String> = described.originalNames.asJsReadonlyMapView()
}

@JsExport
@JsName("KiroConversation")
public class JsKiroConversation(
  public val history: Array<KiroTurn>,
  public val currentMessage: KiroTurn,
  public val problems: Array<String>,
)

@JsExport
@JsName("describeKiroTools")
public fun describeJsKiroTools(tools: Any?): JsKiroTools =
  JsKiroTools(describeKiroTools((jsonElementViewOf(tools) as? JsonArray).orEmpty()))

@JsExport
@JsName("orderKiroConversation")
public fun orderJsKiroConversation(
  turns: Array<KiroTurn>,
  modelId: String,
  tools: JsKiroTools,
): JsKiroConversation {
  val ordered = orderKiroConversation(turns.map { jsonObjectOf(it) }, modelId, tools.described)
  return JsKiroConversation(
    history = ordered.history.map { it.toJs().unsafeCast<KiroTurn>() }.toTypedArray(),
    currentMessage = ordered.currentMessage.toJs().unsafeCast<KiroTurn>(),
    problems = ordered.problems.toTypedArray(),
  )
}

@JsExport
@JsName("emptyKiroTurnText")
public fun emptyJsKiroTurnText(hasToolResults: Boolean): String = emptyKiroTurnText(hasToolResults)

@JsExport
@JsName("kiroImage")
public fun kiroJsImage(image: InlineImage): KiroImage =
  kiroImage(image.mimeType, image.base64).toJs().unsafeCast<KiroImage>()
