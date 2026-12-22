package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

class ClaudeToolsTest {
  @Test
  fun aRequestReachesClaudeCodeAsItsFixtureSays() =
    forEachFixture("tools-out") { input, expected ->
      val renamed = renameClaudeTools(parsed(input.getValue("body")))

      assertSameJsonText(expected.jsonObject.getValue("body"), renamed.request)
      assertEquals(namesIn(expected.jsonObject), renamed.originalNames)
    }

  @Test
  fun aWholeReplyComesBackAsItsFixtureSays() =
    forEachFixture("tools-reply") { input, expected ->
      assertSameJsonText(expected, restoreClaudeToolNames(parsed(input.getValue("body")), namesIn(input)))
    }

  @Test
  fun aStreamComesBackAsItsFixtureSays() =
    forEachFixture("tools-stream") { input, expected ->
      val chunks = input.getValue("chunks").jsonArray
      assertEquals(expected.jsonArray.size, chunks.size)
      chunks.zip(expected.jsonArray) { chunk, expectedChunk ->
        assertSameJsonText(expectedChunk, restoreClaudeToolNameInChunk(parsed(chunk), namesIn(input)))
      }
    }

  private fun namesIn(fixture: JsonObject): Map<String, String> =
    (fixture["toolNames"] as? JsonObject).orEmpty().mapValues { (_, name) -> name.jsonPrimitive.content }
}
