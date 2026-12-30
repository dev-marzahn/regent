package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.jsonArray
import kotlinx.serialization.json.jsonObject
import kotlinx.serialization.json.jsonPrimitive

private const val TOKEN = "sk-ant-oat01-PLANTED-4f1c"

class ClaudeProfileTest {
  @Test
  fun theAccountIsLookedUpAsItsFixtureSays() =
    forEachFixture("profile-request") { input, expected ->
      val request = claudeProfileRequest(input.required("accessToken"), input.required("cliVersion"), ENTRYPOINT)

      if (expected == JsonNull) {
        assertNull(request)
      } else {
        val sent = expected.jsonObject
        val headers = sent.getValue("headers").jsonArray.map { header -> header.jsonArray.map { it.jsonPrimitive.content } }
        assertEquals(sent.text("method"), request?.method)
        assertEquals(sent.text("url"), request?.url)
        assertEquals(headers, buildList { request?.forEachHeader { name, value -> add(listOf(name, value)) } })
      }
    }

  @Test
  fun aProfileRequestPrintedAsTextHidesTheToken() {
    val request = claudeProfileRequest(TOKEN, "99.1.234", ENTRYPOINT)

    assertFalse(TOKEN in "$request")
  }

  @Test
  fun aReplyWithoutAValidAccountIdHasNone() {
    val account = "3f2504e0-4f89-41d3-9a0c-0305e82c3301"
    val accountIds =
      listOf("""{"uuid":"$account"}""", """{"uuid":"$account-1"}""", """{"uuid":"$TOKEN"}""", """{"uuid":5}""", "[]", "null")
        .map { claudeAccountIdIn(Json.parseToJsonElement("""{"account":$it}""").jsonObject) }

    assertEquals(listOf(account, null, null, null, null, null), accountIds)
  }
}
