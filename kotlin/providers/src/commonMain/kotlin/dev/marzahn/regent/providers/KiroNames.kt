package dev.marzahn.regent.providers

internal class UniqueKiroNames(private val longest: Int) {
  private val taken = mutableSetOf<String>()

  fun claim(name: String): String {
    val numbered = generateSequence(2) { it + 1 }.map { "_$it" }.map { name.take(longest - it.length) + it }
    return (sequenceOf(name.take(longest)) + numbered).first(taken::add)
  }
}

internal fun Char.isAllowedInKiroNames(): Boolean =
  this in 'a'..'z' || this in 'A'..'Z' || this in '0'..'9' || this == '_' || this == '-'
