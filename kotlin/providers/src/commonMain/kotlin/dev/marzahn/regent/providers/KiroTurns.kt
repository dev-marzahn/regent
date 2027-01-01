package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

internal const val USER_MESSAGE: String = "userInputMessage"
internal const val REPLY: String = "assistantResponseMessage"
internal const val TOOL_CALLS: String = "toolUses"
private const val CONTEXT = "userInputMessageContext"
private const val TOOL_RESULTS = "toolResults"
private const val EMPTY_REPLY_TEXT = "..."

public fun emptyKiroTurnText(hasToolResults: Boolean): String =
  if (hasToolResults) "Tool results provided." else "continue"

public fun kiroImage(mimeType: String, base64: String): JsonObject = buildJsonObject {
  put("format", mimeType.split('/').getOrNull(1).orEmpty().ifEmpty { mimeType })
  putJsonObject("source") { put("bytes", base64) }
}

internal fun alternatingMessages(turns: List<JsonObject>, modelId: String): List<JsonObject> {
  val runs = mutableListOf<Pair<String, List<JsonObject>>>()
  for ((role, message) in turns.mapNotNull(::messageWithRole)) {
    val run = runs.lastOrNull()?.takeIf { (previousRole) -> previousRole == role }
    if (run == null) runs += role to listOf(message) else runs[runs.lastIndex] = role to run.second + message
  }
  val filler = USER_MESSAGE to listOf(NO_FIELDS)
  if (runs.firstOrNull()?.first == REPLY) runs.add(0, filler)
  if (runs.lastOrNull()?.first != USER_MESSAGE) runs += filler
  return runs.map { (role, run) -> if (role == REPLY) mergedReply(run) else mergedUserMessage(run, modelId) }
}

private fun messageWithRole(turn: JsonObject): Pair<String, JsonObject>? =
  listOf(USER_MESSAGE, REPLY).mapNotNull { role -> (turn[role] as? JsonObject)?.let { role to it } }.singleOrNull()

private fun mergedReply(run: List<JsonObject>): JsonObject =
  run
    .first()
    .with("content", JsonPrimitive(mergedText(run).ifEmpty { EMPTY_REPLY_TEXT }))
    .withList(TOOL_CALLS, run.flatMap { it.listed(TOOL_CALLS) })

private fun mergedUserMessage(run: List<JsonObject>, modelId: String): JsonObject {
  val message = run.reduce { merged, next -> merged.withImagesAndResultsOf(next) }
  val hasToolResults = message.toolResults().isNotEmpty()
  return message
    .with("content", JsonPrimitive(mergedText(run).ifEmpty { emptyKiroTurnText(hasToolResults) }))
    .with("modelId", message["modelId"]?.takeIf { it.isTruthy() } ?: JsonPrimitive(modelId))
    .withTools(emptyList())
}

private fun JsonObject.withImagesAndResultsOf(next: JsonObject): JsonObject =
  withList("images", listed("images") + next.listed("images")).withToolResults(toolResults() + next.toolResults())

private fun mergedText(run: List<JsonObject>): String =
  run
    .map { it["content"].toTextOrJson() }
    .filter { it.isNotEmpty() }
    .joinToString("\n\n")
    .trimLikeJavaScript()

internal fun JsonObject.withMoreText(texts: List<String>): JsonObject =
  with("content", JsonPrimitive((listOf(this["content"].toTextOrJson()) + texts).joinToString("\n\n")))

internal fun JsonObject.toolResults(): List<JsonElement> = context().listed(TOOL_RESULTS)

internal fun JsonObject.withToolResults(results: List<JsonElement>): JsonObject =
  withContext(context().withList(TOOL_RESULTS, results))

internal fun JsonObject.withTools(specifications: List<JsonObject>): JsonObject =
  withContext(context().withList("tools", specifications))

private fun JsonObject.context(): JsonObject = this[CONTEXT] as? JsonObject ?: NO_FIELDS

private fun JsonObject.withContext(context: JsonObject): JsonObject =
  if (context.isEmpty()) without(CONTEXT) else with(CONTEXT, context)

internal fun JsonObject.listed(field: String): List<JsonElement> = (this[field] as? JsonArray).orEmpty()

internal fun JsonElement?.toTextOrJson(): String =
  when (this) {
    null, JsonNull -> ""
    else -> stringOrNull() ?: toJsonText()
  }
