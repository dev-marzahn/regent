# Kotlin library

Regent's provider logic in Kotlin Multiplatform, for the JVM and JavaScript. Regent's server runs the JavaScript build and imports it as `@regent/providers`.

The library does two steps of a Claude Code request, one sent to Claude with a subscription token:

- **Tool names.** On a translated request to the `claude` provider, a tool gets the suffix `_ide` unless it has a `type` (Anthropic's own tools do) or one of Claude Code's tool names. If the client sent at least one tool, the Claude Code tools it didn't send are added, marked unavailable. In a streamed reply, or a whole one in Claude's format, the library gives the client its own names back.
- **Signature.** The library puts Claude Code's [billing header](#signature) first in the system prompt.

The other steps are JavaScript. [Claude Code requests](../open-sse/AGENTS.md#claude-code-requests) lists them and says where Regent calls the library.

## Signature

`signClaudeRequest` takes the request, the CLI version and the entrypoint (`cli` in Regent). It replaces any billing header the client sent with its own, a text block in `system`:

```
x-anthropic-billing-header: cc_version=<CLI version>.<build hash>; cc_entrypoint=<entrypoint>; cch=<signature>;
```

- **Build hash:** the first three hex digits of a SHA-256 over a fixed salt, three characters of the first user message's text (of a `<system-reminder>` block only if it has no other text) and the CLI version.
- **Signature:** the last five hex digits of a seeded xxHash64 over the request's JSON text, with `cch=00000` in the header, every `model` name emptied and every `max_tokens` left out.

Sign last: a later change to anything but `model` and `max_tokens` makes the signature wrong. The text sent must be the text signed. In JavaScript that is `JSON.stringify` of the signed request, in Kotlin its `toJsonText()`.

## Layout

The Gradle build has one module, `providers`. Under `providers/src/`:

| Path | Holds |
|---|---|
| `commonMain/` | The logic, for every target. `ClaudeTools.kt` renames the tools. `ClaudeSignature.kt` signs the request, and adds, finds or removes a billing header; its xxHash64 is in `Hashes.kt`. |
| `jsMain/` | What Regent imports: `Exports.kt` declares the exported functions and their types, `JsJson.kt` converts between JavaScript objects and Kotlin's `JsonObject`. SHA-256 comes from Node, `toJsonText()` from `JSON.stringify`. |
| `jvmMain/` | SHA-256 from the JDK, and in `Json.jvm.kt` a `toJsonText()` that writes what `JSON.stringify` would. |
| `commonTest/` | The tests and the [golden fixtures](#golden-fixtures). |
| `jvmTest/`, `jsTest/` | How each target reads the fixture files. |

## Rules

- **Pure functions.** No network, clock, random source, environment or log. The caller passes such values in and sends the requests itself.
- **No token in a log or error.** Only the request that needs it may carry it.
- **Same JSON as JavaScript.** Key order, numbers, unknown fields and text outside ASCII come out as `JSON.stringify` would write them. A parsed object goes in, never JSON text. The caller's object is never changed.

## Build

Needs the JDK named in [From source](../README.md#other-ways-to-run), found through `JAVA_HOME` or else on the `PATH`, and Node with npm. The first build downloads Gradle and the dependencies. From the repo root:

```bash
bun run kotlin:build
```

The output goes to `kotlin/providers/build/dist/js/productionLibrary/`. While the output, the files under `kotlin/` and `scripts/build-kotlin.mjs` are the same as at the last build, the command does nothing. Otherwise it looks for a library that any checkout on this machine built from the same files and copies it. Neither case needs a JDK. Changes in `commonTest/`, `jsTest/`, Markdown files and the folders Gradle and the IDE write (`build/`, `.gradle/`, `.kotlin/`, `.idea/`) don't count; a change in `jvmTest/` does. Which commands run it for you: [Commands](../CLAUDE.md#commands).

The shared libraries are in `~/.cache/regent/kotlin-library/`, one folder per set of sources; the 20 used last are kept. A damaged library is never copied, and the folder is ignored if another user owns it or can write to it. To clear them and force a build, from the repo root:

```bash
rm -rf ~/.cache/regent/kotlin-library kotlin/providers/build
bun run kotlin:build
```

## Test

From `kotlin/`:

```bash
./gradlew allTests                # on the JVM and on JavaScript
./gradlew :providers:jvmTest --tests 'dev.marzahn.regent.providers.ClaudeToolsTest'
./gradlew :providers:jsNodeTest --tests 'dev.marzahn.regent.providers.ClaudeToolsTest'
```

Give `jsNodeTest` the full class name: with a pattern such as `*ClaudeToolsTest` it runs no test and still passes.

Vitest covers the built library from the repo root:

```bash
bun run kotlin:build
vp test run tests/unit/kotlin-providers.test.js tests/unit/claude-code-golden.test.js
```

## Golden fixtures

`providers/src/commonTest/golden/claude-code/<part>/<case>.json` holds the input and the expected output of one step of a Claude Code request: tool names, signature, identity, messages, headers, sign-in and tokens. `tests/unit/claude-code-golden.test.js` runs every part. The Kotlin tests run what the library implements:

| Part | Kotlin test | What it checks |
|---|---|---|
| `tools-*` | `ClaudeToolsTest` | Every case. |
| `signature` | `ClaudeSignatureTest` | `sign-*`: the signed request. `finalize-*`, which includes JavaScript steps: that signing the expected request again gives the same text, or, for a third-party gateway, that the billing header is removed. `finalize-api-key`, which has no billing header, runs only in Vitest. |
| `identity` | `ClaudeSignatureTest` | `cloak-*` with a billing header: the system prompt. The user id and the `identify-*` cases run only in Vitest. |

To add a case to a part:

1. Create `<part>/<case>.json` with only an `input` object. Take its fields from another case of that part. Use invented tokens and ids: the repo is public.
2. From the repo root, let the current code fill in `expected`:

   ```bash
   bun run kotlin:build
   vp test run tests/unit/claude-code-golden.test.js -u
   ```

3. Read the diff. `-u` accepts whatever the code does, for every fixture: check the new `expected` by hand, and check that no other fixture changed.
4. For a part in the table above, run the [Kotlin tests](#test) too.

After a deliberate change to the output, repeat steps 2 to 4. A new part also needs an entry in `PARTS` in `claude-code-golden.test.js`.
