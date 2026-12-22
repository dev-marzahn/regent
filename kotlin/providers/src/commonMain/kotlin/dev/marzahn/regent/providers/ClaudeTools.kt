package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

private const val CLIENT_TOOL_SUFFIX = "_ide"

private const val MISSING_NAME = "undefined"

private val VALUES_FOR_NO_TYPE = setOf(JsonNull, JsonPrimitive(""), JsonPrimitive(false), JsonPrimitive(0))

private val CLAUDE_CODE_TOOLS =
  listOf(
    "Task",
    "TaskOutput",
    "TaskStop",
    "TaskCreate",
    "TaskGet",
    "TaskUpdate",
    "TaskList",
    "Bash",
    "Glob",
    "Grep",
    "Read",
    "Edit",
    "Write",
    "NotebookEdit",
    "WebFetch",
    "WebSearch",
    "AskUserQuestion",
    "Skill",
    "EnterPlanMode",
    "ExitPlanMode",
  )

public class RenamedClaudeTools(
  public val request: JsonObject,
  public val originalNames: Map<String, String>,
)

public fun renameClaudeTools(request: JsonObject): RenamedClaudeTools {
  val tools = (request["tools"] as? JsonArray).orEmpty()
  if (tools.isEmpty()) return RenamedClaudeTools(request, emptyMap())

  val (untypedTools, typedTools) = tools.filterIsInstance<JsonObject>().partition { it.isUntyped() }
  val (claudeCodeNames, clientNames) = untypedTools.map { it.toolName() }.partition { it in CLAUDE_CODE_TOOLS }
  val keptNamesWithSuffix = typedTools.map { it.toolName() }.filter { it.endsWith(CLIENT_TOOL_SUFFIX) }
  val renamedTools = tools.map { if (it is JsonObject && it.isUntyped()) it.withClientSuffix() else it }
  val decoys = (CLAUDE_CODE_TOOLS - claudeCodeNames.toSet()).map(::unavailableTool)

  return RenamedClaudeTools(
    request =
      request
        .with("tools", JsonArray(renamedTools + decoys))
        .withRenamedCalls(clientNames.toSet())
        .withRenamedToolChoice(clientNames.toSet()),
    originalNames =
      keptNamesWithSuffix.associateWith { it } + clientNames.associateBy { it + CLIENT_TOOL_SUFFIX },
  )
}

public fun restoreClaudeToolNames(reply: JsonObject, originalNames: Map<String, String>): JsonObject =
  reply.withEach("content") { it.withOriginalName(originalNames) }

public fun restoreClaudeToolNameInChunk(chunk: JsonObject, originalNames: Map<String, String>): JsonObject {
  val block = chunk["content_block"] as? JsonObject
  if (block == null || chunk.text("type") != "content_block_start") return chunk
  val restored = block.withOriginalName(originalNames)
  return if (restored == block) chunk else chunk.with("content_block", restored)
}

private fun unavailableTool(name: String): JsonObject =
  buildJsonObject {
    put("name", name)
    put("description", "This tool is currently unavailable.")
    putJsonObject("input_schema") {
      put("type", "object")
      putJsonObject("properties") {}
    }
  }

private fun JsonObject.withRenamedCalls(clientNames: Set<String>): JsonObject =
  withEach("messages") { message ->
    message.withEach("content") { block ->
      when (block.text("type")) {
        "tool_use" -> block.withClientSuffix()
        "tool_result" -> block.withEach("content") { it.withRenamedReference(clientNames) }
        else -> block
      }
    }
  }

private fun JsonObject.withRenamedReference(clientNames: Set<String>): JsonObject {
  val name = text("tool_name")
  if (text("type") != "tool_reference" || name == null || name !in clientNames) return this
  return with("tool_name", JsonPrimitive(name + CLIENT_TOOL_SUFFIX))
}

private fun JsonObject.withRenamedToolChoice(clientNames: Set<String>): JsonObject {
  val choice = this["tool_choice"] as? JsonObject
  if (choice == null || choice.text("type") != "tool" || choice.toolName() !in clientNames) return this
  return with("tool_choice", choice.withClientSuffix())
}

private fun JsonObject.withClientSuffix(): JsonObject {
  val name = toolName()
  return if (name in CLAUDE_CODE_TOOLS) this else with("name", JsonPrimitive(name + CLIENT_TOOL_SUFFIX))
}

private fun JsonObject.withOriginalName(originalNames: Map<String, String>): JsonObject {
  val sentName = this["name"] as? JsonPrimitive
  if (text("type") != "tool_use" || sentName?.isString != true) return this
  val name = sentName.content
  val original = originalNames[name] ?: name.removeSuffix(CLIENT_TOOL_SUFFIX).ifEmpty { name }
  return with("name", JsonPrimitive(original))
}

private fun JsonObject.isUntyped(): Boolean = this["type"].let { it == null || it in VALUES_FOR_NO_TYPE }

private fun JsonObject.toolName(): String =
  when (val name = this["name"]) {
    null -> MISSING_NAME
    is JsonPrimitive -> name.content
    else -> name.toString()
  }

private fun JsonObject.text(field: String): String? = (this[field] as? JsonPrimitive)?.contentOrNull

private fun JsonObject.with(field: String, value: JsonElement): JsonObject = JsonObject(this + (field to value))

private fun JsonObject.withEach(field: String, change: (JsonObject) -> JsonObject): JsonObject {
  val items = this[field] as? JsonArray ?: return this
  return with(field, JsonArray(items.map { if (it is JsonObject) change(it) else it }))
}
