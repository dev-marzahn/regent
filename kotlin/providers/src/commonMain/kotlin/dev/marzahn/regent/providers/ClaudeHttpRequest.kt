package dev.marzahn.regent.providers

public class ClaudeHttpRequest
internal constructor(
  public val method: String,
  public val url: String,
  private val headers: Map<String, String>,
  private val body: String? = null,
) {
  public fun forEachHeader(send: (name: String, value: String) -> Unit) {
    headers.forEach { (name, value) -> send(name, value) }
  }

  public fun body(): String? = body
}
