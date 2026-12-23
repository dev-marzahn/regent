@file:JsModule("node:crypto")

package dev.marzahn.regent.providers

internal external fun createHash(algorithm: String): Hash

internal external interface Hash {
  fun update(text: String): Hash

  fun digest(encoding: String): String
}
