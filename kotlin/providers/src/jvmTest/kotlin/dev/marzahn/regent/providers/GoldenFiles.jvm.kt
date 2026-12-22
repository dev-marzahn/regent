package dev.marzahn.regent.providers

import java.io.File

internal actual fun readGoldenFiles(part: String): Map<String, String> =
  File("src/commonTest/golden/claude-code/$part").listFiles().orEmpty().associate { it.name to it.readText() }
