package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

private const val LONGEST_TOOL_NAME = 64
private const val LONGEST_TOOL_DESCRIPTION = 10_237

public class KiroTools
internal constructor(
  public val specifications: List<JsonObject>,
  internal val sentNames: Map<String, String>,
) {
  public val originalNames: Map<String, String> =
    sentNames.entries
      .filter { (original, sent) -> original != sent }
      .associate { (original, sent) -> sent to original }

  internal val declaredNames: Set<String> = sentNames.values.toSet()
}

public fun describeKiroTools(tools: List<JsonElement>): KiroTools {
  val definitions =
    tools
      .mapIndexedNotNull { index, tool -> (tool as? JsonObject)?.let { toolDefinitionOf(it, index + 1) } }
      .distinctBy { it.name }
  val takenNames = UniqueKiroNames(LONGEST_TOOL_NAME)
  val sentNames = definitions.associate { it.name to takenNames.claim(it.nameKiroTakes()) }
  return KiroTools(
    specifications = definitions.map { it.specification(sentNames.getValue(it.name)) },
    sentNames = sentNames,
  )
}

private class ToolDefinition(
  val name: String,
  private val position: Int,
  private val description: JsonElement?,
  private val schema: JsonElement?,
) {
  fun nameKiroTakes(): String =
    name
      .trimLikeJavaScript()
      .map { if (it.isAllowedInKiroNames()) it else '_' }
      .joinToString("")
      .trim('_')
      .ifEmpty { "tool_$position" }

  fun specification(sentName: String): JsonObject = buildJsonObject {
    putJsonObject("toolSpecification") {
      put("name", sentName)
      put("description", descriptionText().takeCodePoints(LONGEST_TOOL_DESCRIPTION))
      putJsonObject("inputSchema") { put("json", schemaKiroTakes(schema)) }
    }
  }

  private fun descriptionText(): String =
    if (description.isTruthy()) description.toJavaScriptText() else "Tool: $name"
}

private fun toolDefinitionOf(tool: JsonObject, position: Int): ToolDefinition? {
  val function = tool["function"] as? JsonObject ?: NO_FIELDS
  val name = (function.given("name") ?: tool.given("name")).stringOrNull().orEmpty()
  if (name.trimLikeJavaScript().isEmpty()) return null
  return ToolDefinition(
    name = name,
    position = position,
    description = function.given("description") ?: tool.given("description"),
    schema = function.given("parameters") ?: tool.given("parameters") ?: tool.given("input_schema"),
  )
}

private fun String.takeCodePoints(count: Int): String {
  var end = 0
  repeat(count) { if (end < length) end += if (isSurrogatePairAt(end)) 2 else 1 }
  return take(end)
}

private fun String.isSurrogatePairAt(index: Int): Boolean =
  this[index].isHighSurrogate() && getOrNull(index + 1)?.isLowSurrogate() == true

private fun schemaKiroTakes(schema: JsonElement?): JsonElement {
  if (schema is JsonArray) return schema.withoutRefusedFields()
  val cleaned = (schema as? JsonObject ?: NO_FIELDS).withoutRefusedFields() as JsonObject
  val properties = cleaned["properties"] as? JsonObject ?: NO_FIELDS
  val described = cleaned.with("type", JsonPrimitive("object")).with("properties", properties)
  val required = cleaned["required"] as? JsonArray ?: return described
  return described.withList("required", required.filter { it.stringOrNull()?.let(properties::containsKey) == true }.distinct())
}

private fun JsonElement.withoutRefusedFields(): JsonElement =
  when (this) {
    is JsonPrimitive -> this
    is JsonArray -> JsonArray(map { it.withoutRefusedFields() })
    is JsonObject ->
      JsonObject(
        filterNot { (field, value) -> isRefusedInSchemas(field, value) }
          .mapValues { (_, value) -> value.withoutRefusedFields() }
      )
  }

private fun isRefusedInSchemas(field: String, value: JsonElement): Boolean =
  field == "additionalProperties" || (field == "required" && value is JsonArray && value.isEmpty())
