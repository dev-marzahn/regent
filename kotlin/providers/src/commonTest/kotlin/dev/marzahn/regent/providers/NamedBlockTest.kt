package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject

class NamedBlockTest {
  @Test
  fun aRenamedBlockKeepsItsFieldOrderAndEveryOtherField() {
    val block = Json.parseToJsonElement("""{"type":"tool_use","name":"grüße","input":{"b":1.50,"a":null}}""")

    val renamed = renameBlock(block.jsonObject, "Bash")

    assertEquals("""{"type":"tool_use","name":"Bash","input":{"b":1.50,"a":null}}""", renamed.toString())
  }
}
