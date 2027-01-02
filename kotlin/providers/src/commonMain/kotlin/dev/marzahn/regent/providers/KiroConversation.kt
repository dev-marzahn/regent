package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val LONGEST_CALL_ID = 64
private const val CALL_ID = "toolUseId"

public class KiroConversation
internal constructor(
  public val history: List<JsonObject>,
  public val currentMessage: JsonObject,
  public val problems: List<String>,
)

public fun orderKiroConversation(
  turns: List<JsonObject>,
  modelId: String,
  tools: KiroTools,
): KiroConversation {
  val messages = alternatingMessages(turns, modelId)
  val pairing = ToolPairing(tools)
  val paired =
    messages.drop(1).chunked(2).flatMapIndexed { index, (reply, answer) ->
      pairing.paired(reply, answer, replyPosition = 2 * index + 1)
    }
  val ordered = listOf(messages.first().withResultsAsText()) + paired
  val sent = ordered.dropLast(1) + ordered.last().withTools(tools.specifications)
  val sentTurns =
    sent.mapIndexed { index, message ->
      JsonObject(mapOf((if (index % 2 == 0) USER_MESSAGE else REPLY) to message))
    }
  return KiroConversation(
    history = sentTurns.dropLast(1),
    currentMessage = sentTurns.last(),
    problems = problemsKiroRefuses(sentTurns, tools.declaredNames),
  )
}

private class ToolPairing(private val tools: KiroTools) {
  private val callIds = UniqueKiroNames(LONGEST_CALL_ID)

  fun paired(reply: JsonObject, answer: JsonObject, replyPosition: Int): List<JsonObject> {
    val unclaimed = answer.toolResults().map(::toolResultOf).toMutableList()
    val keptCalls = mutableListOf<JsonObject>()
    val keptResults = mutableListOf<JsonObject>()
    val callTexts = mutableListOf<String>()
    val resultTexts = mutableListOf<String>()

    reply.listed(TOOL_CALLS).forEachIndexed { index, json ->
      val call = ToolCall(json as? JsonObject ?: NO_FIELDS, tools.sentNames)
      val result = unclaimed.firstOrNull { it.callId() == call.id }?.also(unclaimed::remove)
      if (result != null && call.input != null && call.name in tools.declaredNames) {
        val usableId = call.id.filter { it.isAllowedInKiroNames() }
        val id = JsonPrimitive(callIds.claim(usableId.ifEmpty { "call_msg${replyPosition}_tc${index}_${call.name}" }))
        keptCalls += JsonObject(mapOf(CALL_ID to id, "name" to JsonPrimitive(call.name), "input" to call.input))
        keptResults += result.with(CALL_ID, id)
      } else {
        callTexts += call.text
        if (result != null) resultTexts += textOf(result)
      }
    }
    return listOf(
      reply.withMoreText(callTexts).withList(TOOL_CALLS, keptCalls),
      answer.withMoreText(resultTexts + unclaimed.map(::textOf)).withToolResults(keptResults),
    )
  }
}

private class ToolCall(call: JsonObject, sentNames: Map<String, String>) {
  val id: String = call.callId()
  val name: String? =
    call["name"].takeIf { it.isTruthy() }?.toJavaScriptText()?.let { sentNames[it] ?: it }
  val input: JsonObject? =
    when (val input = call["input"]) {
      null, JsonNull -> NO_FIELDS
      is JsonObject -> input
      else -> input.stringOrNull()?.let(::parsedJsonObject)
    }
  val text: String =
    "[Tool call: ${name ?: "unknown"}(${(call["input"].takeIf { it.isTruthy() } ?: NO_FIELDS).toTextOrJson()})]"
}

private fun JsonObject.withResultsAsText(): JsonObject =
  withMoreText(toolResults().map { textOf(toolResultOf(it)) }).withToolResults(emptyList())

private fun toolResultOf(json: JsonElement): JsonObject {
  val result = json as? JsonObject ?: NO_FIELDS
  val parts = (result["content"] as? JsonArray ?: listOf(result["content"])).map { it.partText() }
  return JsonObject(
    mapOf(
      CALL_ID to JsonPrimitive(result.callId()),
      "status" to JsonPrimitive(if (result["status"].stringOrNull() == "error") "error" else "success"),
      "content" to JsonArray(parts.ifEmpty { listOf("") }.map { JsonObject(mapOf("text" to JsonPrimitive(it))) }),
    )
  )
}

private fun JsonElement?.partText(): String = ((this as? JsonObject)?.given("text") ?: this).toTextOrJson()

private fun textOf(result: JsonObject): String {
  val texts = result.listed("content").map { it.partText() }.filter { it.isNotEmpty() }
  val failure = if (result["status"].stringOrNull() == "error") " (error)" else ""
  return "[Tool result$failure: ${texts.joinToString("\n")}]"
}

private fun JsonObject.callId(): String = this[CALL_ID].stringOrNull().orEmpty()

internal fun problemsKiroRefuses(turns: List<JsonObject>, declaredNames: Set<String>): List<String> = buildList {
  val usedIds = mutableSetOf<String>()
  turns.forEachIndexed { index, turn ->
    val reply = turn[REPLY] as? JsonObject
    if ((reply == null) != (index % 2 == 0)) add("role:$index")
    val calls = reply?.listed(TOOL_CALLS).orEmpty().filterIsInstance<JsonObject>()
    if (reply != null && calls.map { it.callId() }.sorted() != turns.resultIdsAt(index + 1).sorted()) add("pair:$index")
    for (call in calls) {
      if (call.callId().isEmpty() || !usedIds.add(call.callId())) add("id:$index")
      if (call["name"].stringOrNull() !in declaredNames) add("spec:$index")
    }
  }
  if (turns.resultIdsAt(0).isNotEmpty()) add("orphan:0")
  if (turns.userMessageAt(turns.lastIndex)["content"].stringOrNull().isNullOrEmpty()) add("current")
}

private fun List<JsonObject>.userMessageAt(index: Int): JsonObject =
  getOrNull(index)?.get(USER_MESSAGE) as? JsonObject ?: NO_FIELDS

private fun List<JsonObject>.resultIdsAt(index: Int): List<String> =
  userMessageAt(index).toolResults().filterIsInstance<JsonObject>().map { it.callId() }
