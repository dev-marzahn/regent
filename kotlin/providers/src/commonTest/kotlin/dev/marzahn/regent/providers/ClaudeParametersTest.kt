package dev.marzahn.regent.providers

import kotlin.test.Test

class ClaudeParametersTest {
  @Test
  fun aRequestsParametersAreCleanedAsTheirFixtureSays() =
    forEachFixture("messages") { input, expected ->
      if (input.text("step") == "parameters") assertSameJsonText(expected, cleaned(input))
    }
}
