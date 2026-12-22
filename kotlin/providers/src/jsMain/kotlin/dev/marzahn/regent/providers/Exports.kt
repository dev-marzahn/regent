@file:OptIn(ExperimentalJsExport::class)

package dev.marzahn.regent.providers

@JsExport
public external interface NamedBlock {
  public val name: String
}

@JsExport
@JsName("renameBlock")
public fun renameJsBlock(block: NamedBlock, name: String): NamedBlock =
  renameBlock(jsonObjectOf(block), name).toJs().unsafeCast<NamedBlock>()
