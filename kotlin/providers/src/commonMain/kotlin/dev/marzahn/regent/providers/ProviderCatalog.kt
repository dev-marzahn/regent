package dev.marzahn.regent.providers

import kotlinx.serialization.SerialName
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.Json

public val providerCatalog: List<CatalogProvider> by lazy { Json.decodeFromString(providerCatalogJson()) }

@Serializable
public data class CatalogProvider(
  public val id: String,
  public val name: String,
  public val format: ChatFormat,
  public val url: String,
  public val headers: Map<String, String>,
  public val credential: CredentialHeader,
  public val models: List<CatalogModel>,
  public val takesAnyModelId: Boolean,
  public val keyUrl: String? = null,
  public val riskNotice: String? = null,
)

@Serializable
public enum class ChatFormat {
  @SerialName("claude")
  ANTHROPIC_MESSAGES,

  @SerialName("openai")
  CHAT_COMPLETIONS,

  @SerialName("openai-responses")
  RESPONSES,
}

@Serializable
public data class CredentialHeader(
  public val name: String,
  public val prefix: String,
)

@Serializable
public data class CatalogModel(
  public val id: String,
  public val name: String,
)
