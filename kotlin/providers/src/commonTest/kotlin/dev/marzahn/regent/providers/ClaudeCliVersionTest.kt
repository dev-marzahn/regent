package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject

class ClaudeCliVersionTest {
  @Test
  fun aHeaderNamesTheVersionItsFixtureSays() =
    forEachFixture("cli-version") { input, expected ->
      val version = input.required("cliVersion")
      val headers = input.getValue("headers").headerPairs().map { (name, value) -> name to withClaudeCliVersion(value, version) }

      assertEquals(expected.headerPairs(), headers)
    }

  @Test
  fun aReleaseIsUsedOnlyWithAPlainVersionAndNeverBelowTheOldest() {
    val versions =
      listOf("\"2.10.0\"", "\"2.9.10\"", "\"2.9.8\"", "\"1.99.99\"", "\"2.10.0-beta\"", "\"99.0.0; evil=1\"", "5", "null")
        .map { claudeCliVersionIn(Json.parseToJsonElement("""{"version":$it}""").jsonObject, oldest = "2.9.9") }

    assertEquals(listOf("2.10.0", "2.9.10", "2.9.9", "2.9.9", null, null, null, null), versions)
  }
}
