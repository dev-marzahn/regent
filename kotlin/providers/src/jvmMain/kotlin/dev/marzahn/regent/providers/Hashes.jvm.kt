package dev.marzahn.regent.providers

import java.security.MessageDigest

internal actual fun sha256Hex(text: String): String =
  MessageDigest.getInstance("SHA-256")
    .digest(text.replace(LONE_SURROGATE, "\uFFFD").encodeToByteArray())
    .toHexString()
