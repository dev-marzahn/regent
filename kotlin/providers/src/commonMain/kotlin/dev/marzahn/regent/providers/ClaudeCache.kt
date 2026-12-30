package dev.marzahn.regent.providers

import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

private val DEFERRED = JsonPrimitive(true)

public fun markClaudeCache(request: JsonObject, asksForOneHour: Boolean): JsonObject {
  val marked = request.withCacheMarkers()
  return if (asksForOneHour) marked.withOneHourMessages() else marked
}

private fun JsonObject.withCacheMarkers(): JsonObject {
  val asksForAutomaticCaching = isCacheMarked()
  val request = if (asksForAutomaticCaching) withoutAnyCacheMarker() else this
  val withMarkedHead = request.withEach("messages") { it.withContentInList() }.withMarkedHead()
  val hasRoom = withMarkedHead.topLevelMarkers() < MOST_CACHE_MARKERS
  val marked =
    if (hasRoom) withMarkedHead.withUnmarkedMessages().withMarkedLastExchange().withMarkedTail(asksForAutomaticCaching)
    else withMarkedHead
  return marked.withoutSurplusMessageMarkers()
}

internal fun JsonObject.withTranslatedCacheMarkers(asksForAutomaticCaching: Boolean): JsonObject =
  withEach("system") { it.withoutCacheMarker() }
    .withEach("tools") { it.withoutCacheMarker() }
    .withMarkedHead()
    .withUnmarkedMessages()
    .withMarkedLastTurn { it.isReply() }
    .withMarkedTail(asksForAutomaticCaching)
    .withoutSurplusMessageMarkers()

private fun JsonObject.withMarkedHead(): JsonObject =
  withOnlyMarkedItem("system") { it.lastIndex }
    .withOnlyMarkedItem("tools") { tools -> tools.indexOfLast { !it.isDeferred() } }

private fun JsonObject.withOneHourMessages(): JsonObject {
  val marked = if (cacheMarkersIn("messages") > 0) this else withLastMessage { it.withMarkedEnd() }
  return marked.withEachBlockIn("messages") {
    if (it.isCacheMarked()) it.withCacheMarker(ONE_HOUR_MARKER) else it
  }
}

private fun JsonObject.withOnlyMarkedItem(field: String, indexToMark: (JsonArray) -> Int): JsonObject {
  val items = this[field] as? JsonArray ?: return this
  val marked = indexToMark(items)
  val changed =
    items.mapIndexed { index, item ->
      when {
        item !is JsonObject -> item
        index == marked -> item.withCacheMarker(ONE_HOUR_MARKER)
        else -> item.withoutCacheMarker()
      }
    }
  return with(field, JsonArray(changed))
}

private fun JsonObject.withUnmarkedMessages(): JsonObject =
  withEach("messages") { message -> message.withEach("content") { it.withoutCacheMarker() } }

private fun JsonObject.withMarkedTail(asksForAutomaticCaching: Boolean): JsonObject = withLastMessage {
  when {
    asksForAutomaticCaching -> it.withMarkedEnd()
    it.isUnmarkedToolResultTurn() -> it.withMarkedBlock(it.lastCacheableBlock())
    else -> it
  }
}

private fun JsonObject.withMarkedLastExchange(): JsonObject {
  val hasMarkableReply = (this["messages"] as? JsonArray).orEmpty().any { it.isReply() && it.lastCacheableBlock() >= 0 }
  return withMarkedLastTurn { !hasMarkableReply || it.isReply() }
}

private fun JsonObject.withMarkedLastTurn(accepts: (JsonElement) -> Boolean): JsonObject {
  val messages = this["messages"] as? JsonArray ?: return this
  val marked = messages.indexOfLast { accepts(it) && it.lastCacheableBlock() >= 0 }
  return with("messages", messages.withItem(marked) { it.withMarkedBlock(it.lastCacheableBlock()) })
}

private fun JsonObject.withLastMessage(change: (JsonObject) -> JsonObject): JsonObject {
  val messages = this["messages"] as? JsonArray ?: return this
  return with("messages", messages.withItem(messages.lastIndex, change))
}

private fun JsonObject.withMarkedEnd(): JsonObject {
  val text = this["content"].stringOrNull()
  val listed = if (text == null) this else with("content", JsonArray(listOf(textBlock(text))))
  return listed.withMarkedBlock(listed.lastCacheableBlock { !it.isBlankText() })
}

private fun JsonObject.withMarkedBlock(index: Int): JsonObject {
  val blocks = this["content"] as? JsonArray ?: return this
  return with("content", blocks.withItem(index) { it.withCacheMarker(FIVE_MINUTE_MARKER) })
}

private fun JsonElement.lastCacheableBlock(accepts: (JsonElement) -> Boolean = { true }): Int =
  listedBlocks().indexOfLast { it is JsonObject && !it.isThinking() && accepts(it) }

private fun JsonObject.isUnmarkedToolResultTurn(): Boolean =
  roleOrNull() == "user" &&
    listedBlocks().any { it.typeOrNull() == "tool_result" } &&
    listedBlocks().none { it.isCacheMarked() }

private fun JsonObject.topLevelMarkers(): Int {
  val contents = (this["messages"] as? JsonArray).orEmpty().flatMap { it.listedBlocks() }
  return contents.count { it.isCacheMarked() } + topLevelMarkersIn("system") + topLevelMarkersIn("tools")
}

private fun JsonObject.topLevelMarkersIn(field: String): Int =
  (this[field] as? JsonArray ?: listOf(this[field])).count { it.isCacheMarked() }

private fun JsonElement.isDeferred(): Boolean = (this as? JsonObject)?.get("defer_loading") == DEFERRED
