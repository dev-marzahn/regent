# Kotlin library

Regent's provider logic in Kotlin Multiplatform, for the JVM and JavaScript. Regent's server runs the JavaScript build and imports it as `@regent/providers`.

The library renames tools for Claude Code. On a translated request to the `claude` provider with a subscription token, a tool gets the suffix `_ide` unless it has a `type` (Anthropic's own tools do) or one of Claude Code's tool names. If the client sent at least one tool, the Claude Code tools it didn't send are added, marked unavailable. In a whole JSON reply, the library gives the client its own names back. Restoring them in a streamed reply and the other steps of a Claude Code request are [JavaScript in `open-sse/`](../open-sse/AGENTS.md#claude-code-requests).

## Layout

The Gradle build has one module, `providers`. Under `providers/src/`:

| Path | Holds |
|---|---|
| `commonMain/` | The logic, for every target. `ClaudeTools.kt` renames the tools. |
| `jsMain/` | What Regent imports: `Exports.kt` declares the exported functions and their types, `JsJson.kt` converts between JavaScript objects and Kotlin's `JsonObject`. |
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

The output goes to `kotlin/providers/build/dist/js/productionLibrary/`. While the output and the files under `kotlin/` are the same as at the last build, the command does nothing and needs no JDK. Changes in `commonTest/`, `jsTest/` and the folders Gradle and the IDE write (`build/`, `.gradle/`, `.kotlin/`, `.idea/`) don't count; a change in `jvmTest/` does. Which commands run it for you: [Commands](../CLAUDE.md#commands).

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

`providers/src/commonTest/golden/claude-code/<part>/<case>.json` holds the input and the expected output of one step of a Claude Code request: tool names, signature, identity, messages, headers, sign-in and tokens. `tests/unit/claude-code-golden.test.js` runs every part. `ClaudeToolsTest` runs the `tools-*` parts, which the library implements.

To add a case to a part:

1. Create `<part>/<case>.json` with only an `input` object. Take its fields from another case of that part. Use invented tokens and ids: the repo is public.
2. From the repo root, let the current code fill in `expected`:

   ```bash
   bun run kotlin:build
   vp test run tests/unit/claude-code-golden.test.js -u
   ```

3. Read the diff. `-u` accepts whatever the code does, for every fixture: check the new `expected` by hand, and check that no other fixture changed.
4. For a `tools-*` part, run the [Kotlin tests](#test) too.

After a deliberate change to the output, repeat steps 2 to 4. A new part also needs an entry in `PARTS` in `claude-code-golden.test.js`.
