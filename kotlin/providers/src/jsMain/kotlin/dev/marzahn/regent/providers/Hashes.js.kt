package dev.marzahn.regent.providers

internal actual fun sha256Hex(text: String): String = createHash("sha256").update(text).digest("hex")
