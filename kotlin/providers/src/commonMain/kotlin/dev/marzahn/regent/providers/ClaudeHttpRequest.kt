package dev.marzahn.regent.providers

public class ClaudeHttpRequest
internal constructor(
  public val method: String,
  public val url: String,
  private val headers: Map<String, String>,
) {
  public fun forEachHeader(send: (name: String, value: String) -> Unit) {
    headers.forEach { (name, value) -> send(name, value) }
  }
}
