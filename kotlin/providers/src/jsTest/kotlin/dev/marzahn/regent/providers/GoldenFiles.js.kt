package dev.marzahn.regent.providers

private const val KOTLIN_DIR_FROM_TEST_PACKAGE = "../../../.."

internal actual fun readGoldenFiles(folder: String): Map<String, String> {
  val dir = "$KOTLIN_DIR_FROM_TEST_PACKAGE/providers/src/commonTest/golden/$folder"
  return readdirSync(dir).associateWith { readFileSync("$dir/$it", "utf8") }
}
