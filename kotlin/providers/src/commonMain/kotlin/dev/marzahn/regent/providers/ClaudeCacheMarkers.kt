package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private const val MARKER = "cache_control"
private const val ONE_HOUR = "1h"
internal const val MOST_CACHE_MARKERS: Int = 4

private val FIELDS_HOLDING_BLOCKS = listOf("content", "source")
private val INSTRUCTION_ROLES = setOf("system", "developer")

internal val FIVE_MINUTE_MARKER: JsonObject = JsonObject(mapOf("type" to JsonPrimitive("ephemeral")))
internal val ONE_HOUR_MARKER: JsonObject = FIVE_MINUTE_MARKER.with("ttl", JsonPrimitive(ONE_HOUR))

public fun asksForOneHourClaudeCache(request: JsonObject): Boolean {
  val messages = (request["messages"] as? JsonArray).orEmpty().dropWhile { it.roleOrNull() in INSTRUCTION_ROLES }
  return request.isMarkedForOneHour() || messages.any { it.holdsOneHourMarker() }
}

internal fun JsonObject.hasOneHourCacheMarker(): Boolean =
  listOf("system", "tools", "messages").any { this[it].holdsOneHourMarker() }

private fun JsonElement?.holdsOneHourMarker(): Boolean = countBlocks { it.isMarkedForOneHour() } > 0

internal fun JsonElement?.isCacheMarked(): Boolean = (this as? JsonObject)?.get(MARKER).isTruthy()

internal fun JsonObject.withCacheMarker(marker: JsonObject): JsonObject = with(MARKER, marker)

internal fun JsonObject.withoutCacheMarker(): JsonObject = without(MARKER)

internal fun JsonObject.withoutAnyCacheMarker(): JsonObject =
  listOf("system", "tools", "messages").fold(withoutCacheMarker()) { request, part ->
    request.withEachBlockIn(part) { it.withoutCacheMarker() }
  }

internal fun JsonObject.withoutSurplusMessageMarkers(): JsonObject {
  val room = MOST_CACHE_MARKERS - cacheMarkersIn("system") - cacheMarkersIn("tools")
  val messages = this["messages"] ?: return this
  return with("messages", messages.withoutFirstCacheMarkers(messages.cacheMarkers() - room))
}

private fun JsonElement.withoutFirstCacheMarkers(count: Int): JsonElement =
  when {
    count <= 0 -> this
    this is JsonArray -> JsonArray(itemsWithoutFirstCacheMarkers(count))
    this is JsonObject -> blockWithoutFirstCacheMarkers(count)
    else -> this
  }

private fun List<JsonElement>.itemsWithoutFirstCacheMarkers(count: Int): List<JsonElement> {
  val markersBefore = runningFold(0) { markers, item -> markers + item.cacheMarkers() }
  return zip(markersBefore) { item, before -> item.withoutFirstCacheMarkers(count - before) }
}

private fun JsonObject.blockWithoutFirstCacheMarkers(count: Int): JsonObject {
  val holders = FIELDS_HOLDING_BLOCKS.filter { it in this }
  val held = holders.map { getValue(it) }
  val block = JsonObject(this + holders.zip(held.itemsWithoutFirstCacheMarkers(count)))
  val removesOwn = isCacheMarked() && held.sumOf { it.cacheMarkers() } < count
  return if (removesOwn) block.withoutCacheMarker() else block
}

internal fun JsonObject.cacheMarkersIn(field: String): Int = this[field].cacheMarkers()

private fun JsonElement?.cacheMarkers(): Int = countBlocks { it.isCacheMarked() }

internal fun JsonObject.withEachBlockIn(field: String, change: (JsonObject) -> JsonObject): JsonObject {
  val holder = this[field] ?: return this
  return with(field, holder.withEachBlock(change))
}

private fun JsonElement.withEachBlock(change: (JsonObject) -> JsonObject): JsonElement =
  when (this) {
    is JsonArray -> JsonArray(map { it.withEachBlock(change) })
    is JsonObject -> change(FIELDS_HOLDING_BLOCKS.fold(this) { block, field -> block.withEachBlockIn(field, change) })
    is JsonPrimitive -> this
  }

private fun JsonElement?.countBlocks(matches: (JsonObject) -> Boolean): Int =
  when (this) {
    is JsonArray -> sumOf { it.countBlocks(matches) }
    is JsonObject -> FIELDS_HOLDING_BLOCKS.sumOf { this[it].countBlocks(matches) } + if (matches(this)) 1 else 0
    is JsonPrimitive, null -> 0
  }

private fun JsonObject.isMarkedForOneHour(): Boolean =
  (this[MARKER] as? JsonObject)?.get("ttl").stringOrNull() == ONE_HOUR
