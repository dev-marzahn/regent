package dev.marzahn.regent.providers

import java.io.File

internal actual fun readGoldenFiles(folder: String): Map<String, String> =
  File("src/commonTest/golden/$folder").listFiles().orEmpty().associate { it.name to it.readText() }
