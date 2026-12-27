package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.contentOrNull
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

private const val CLIENT_TOOL_SUFFIX = "_ide"

private const val MISSING_NAME = "undefined"

private val CLIENT_TOOL_TYPES =
  setOf(null, JsonNull, JsonPrimitive(""), JsonPrimitive(false), JsonPrimitive(0), JsonPrimitive("custom"))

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

  val (clientTools, anthropicTools) = tools.filterIsInstance<JsonObject>().partition { it.isClientTool() }
  val declaredNames = clientTools.map { it.toolName() }.toSet()
  val renamedNames = declaredNames - CLAUDE_CODE_TOOLS
  val keptNamesWithSuffix = anthropicTools.map { it.toolName() }.filter { it.endsWith(CLIENT_TOOL_SUFFIX) }
  val renamedTools = tools.map { if (it is JsonObject && it.isClientTool()) it.withClientSuffix(renamedNames) else it }
  val decoys = (CLAUDE_CODE_TOOLS - declaredNames).map(::unavailableTool)

  return RenamedClaudeTools(
    request =
      request
        .with("tools", JsonArray(renamedTools + decoys))
        .withRenamedCalls(renamedNames)
        .withRenamedToolChoice(renamedNames),
    originalNames =
      keptNamesWithSuffix.associateWith { it } + renamedNames.associateBy { it + CLIENT_TOOL_SUFFIX },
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

private fun JsonObject.withRenamedCalls(renamedNames: Set<String>): JsonObject =
  withEach("messages") { message ->
    message.withEach("content") { block ->
      when (block.text("type")) {
        "tool_use" -> block.withClientSuffix(renamedNames)
        "tool_result" -> block.withEach("content") { it.withRenamedReference(renamedNames) }
        else -> block
      }
    }
  }

private fun JsonObject.withRenamedReference(renamedNames: Set<String>): JsonObject {
  val name = text("tool_name")
  if (text("type") != "tool_reference" || name == null || name !in renamedNames) return this
  return with("tool_name", JsonPrimitive(name + CLIENT_TOOL_SUFFIX))
}

private fun JsonObject.withRenamedToolChoice(renamedNames: Set<String>): JsonObject {
  val choice = this["tool_choice"] as? JsonObject
  if (choice == null || choice.text("type") != "tool") return this
  return with("tool_choice", choice.withClientSuffix(renamedNames))
}

private fun JsonObject.withClientSuffix(renamedNames: Set<String>): JsonObject {
  val name = toolName()
  return if (name in renamedNames) with("name", JsonPrimitive(name + CLIENT_TOOL_SUFFIX)) else this
}

private fun JsonObject.withOriginalName(originalNames: Map<String, String>): JsonObject {
  val sentName = this["name"] as? JsonPrimitive
  if (text("type") != "tool_use" || sentName?.isString != true) return this
  val name = sentName.content
  val original = originalNames[name] ?: name.removeSuffix(CLIENT_TOOL_SUFFIX).ifEmpty { name }
  return with("name", JsonPrimitive(original))
}

private fun JsonObject.isClientTool(): Boolean = this["type"] in CLIENT_TOOL_TYPES

private fun JsonObject.toolName(): String =
  when (val name = this["name"]) {
    null -> MISSING_NAME
    is JsonPrimitive -> name.content
    else -> name.toString()
  }

private fun JsonObject.text(field: String): String? = (this[field] as? JsonPrimitive)?.contentOrNull

private fun JsonObject.withEach(field: String, change: (JsonObject) -> JsonObject): JsonObject {
  val items = this[field] as? JsonArray ?: return this
  return with(field, JsonArray(items.map { if (it is JsonObject) change(it) else it }))
}
