@file:JsModule("node:fs")

package dev.marzahn.regent.providers

internal external fun readdirSync(path: String): Array<String>

internal external fun readFileSync(path: String, encoding: String): String
