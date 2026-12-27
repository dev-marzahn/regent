package dev.marzahn.regent.providers

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue

class ProviderCatalogTest {
  @Test
  fun openRouterListsNoChatModelsButTakesAnyModelId() {
    val openRouter = provider("openrouter")

    assertEquals("OpenRouter", openRouter.name)
    assertEquals(ChatFormat.CHAT_COMPLETIONS, openRouter.format)
    assertEquals("https://openrouter.ai/api/v1/chat/completions", openRouter.url)
    assertEquals(setOf("HTTP-Referer", "X-Title"), openRouter.headers.keys)
    assertEquals(CredentialHeader("Authorization", prefix = "Bearer "), openRouter.credential)
    assertEquals(emptyList(), openRouter.models)
    assertTrue(openRouter.takesAnyModelId)
    assertEquals("https://openrouter.ai/settings/keys", openRouter.keyUrl)
    assertNull(openRouter.riskNotice)
  }

  @Test
  fun chutesListsNoChatModelsAndDoesNotTakeAnyModelId() {
    val chutes = provider("chutes")

    assertEquals(emptyList(), chutes.models)
    assertFalse(chutes.takesAnyModelId)
  }

  @Test
  fun anthropicTakesTheBareKeyInItsOwnHeader() {
    val anthropic = provider("anthropic")

    assertEquals("Anthropic", anthropic.name)
    assertEquals(ChatFormat.ANTHROPIC_MESSAGES, anthropic.format)
    assertEquals("https://api.anthropic.com/v1/messages", anthropic.url)
    assertEquals("2023-06-01", anthropic.headers["anthropic-version"])
    assertEquals(CredentialHeader("x-api-key", prefix = ""), anthropic.credential)
    assertTrue(CatalogModel("claude-opus-4-20250514", "Claude Opus 4") in anthropic.models)
    assertFalse(anthropic.takesAnyModelId)
    assertEquals("https://console.anthropic.com/settings/keys", anthropic.keyUrl)
    assertNull(anthropic.riskNotice)
  }

  @Test
  fun claudeCodeTakesASubscriptionTokenAndCarriesTheRiskNotice() {
    val claudeCode = provider("claude")

    assertEquals("Claude Code", claudeCode.name)
    assertEquals(ChatFormat.ANTHROPIC_MESSAGES, claudeCode.format)
    assertEquals("https://api.anthropic.com/v1/messages?beta=true", claudeCode.url)
    assertEquals("cli", claudeCode.headers["X-App"])
    assertEquals(CredentialHeader("Authorization", prefix = "Bearer "), claudeCode.credential)
    assertTrue(CatalogModel("claude-opus-5-5", "Claude Opus 5.5") in claudeCode.models)
    assertFalse(claudeCode.takesAnyModelId)
    assertNull(claudeCode.keyUrl)
    assertTrue("restricted or banned" in claudeCode.riskNotice.orEmpty())
  }

  private fun provider(id: String): CatalogProvider = providerCatalog.single { it.id == id }
}
