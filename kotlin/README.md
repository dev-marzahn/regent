# Kotlin library

Regent's provider logic in Kotlin Multiplatform, for the JVM and JavaScript. Regent's server runs the JavaScript build and imports it as `@regent/providers`.

The library has two parts:

- **[Provider catalog](#provider-catalog):** the address, headers and models of Claude Code and of the providers that chat with only an API key. It is for Kotlin callers: the JavaScript build doesn't export it, and Regent reads its own registry.
- **[Claude Code requests](#claude-code-requests):** the tool names, parameters, identity and signature of a request sent to Claude with a subscription token, and the lookup of its account id.

## Provider catalog

`providerCatalog` in the package `dev.marzahn.regent.providers` is a `List<CatalogProvider>`:

```kotlin
val anthropic = providerCatalog.single { it.id == "anthropic" }
val credential = anthropic.credential
val headers = anthropic.headers + (credential.name to credential.prefix + apiKey)
```

Send a `POST` to `url` with these headers and `Content-Type: application/json`. The fields:

| Field | Holds |
|---|---|
| `id`, `name` | The provider's id in Regent and its display name. |
| `format` | The format of the request body: `ANTHROPIC_MESSAGES`, `CHAT_COMPLETIONS` or `RESPONSES`. |
| `url` | The full address, path and query included. |
| `headers` | The provider's fixed headers, without the credential. |
| `credential` | The header that carries the key: its `name`, and the `prefix` to put before the key (`Bearer ` with a space, or empty). |
| `models` | The chat models, each with the `id` to send and a display name. Can be empty. |
| `takesAnyModelId` | Whether the registry marks the provider as accepting any model id (`passthroughModels`), so you can send one that `models` doesn't list. |
| `keyUrl` | The page where a user gets a key, or `null`. |
| `riskNotice` | A warning to show before a user connects an account, or `null`. |

Claude Code's entry (`claude`) takes a subscription token instead of an API key. Its headers are the registry's; Regent replaces some of them per request. [Claude Code requests](../open-sse/AGENTS.md#claude-code-requests) lists the other steps such a request needs.

### Which providers are in it

Claude Code, and each provider that chats in one of the three formats with only an API key. The catalog leaves out a provider that:

- is hidden or deprecated in Regent;
- needs no key, or needs more than a key, such as an account id or a region;
- speaks another format, or has no single format that all its chat models take;
- needs code of its own for its address, headers or signature. `NEEDS_ITS_EXECUTOR` in `scripts/provider-catalog.mjs` names these, each with the reason.

The command below prints the ids in the catalog, and the API-key chat providers it leaves out with the reason for each.

### Updating the catalog

The source is Regent's provider registry in `open-sse/providers/`, with the text of the risk notice from `src/shared/constants/providersDisplay.js`. After a change to either, run this from the repo root and commit the result:

```bash
bun run providers:catalog
```

It writes `kotlin/providers/src/commonMain/resources/provider-catalog.json`; don't edit that file by hand. The fast test `tests/unit/provider-catalog.test.js` fails while the file differs from the registry. It also fails when an API-key provider's entry doesn't match the address, headers and body Regent sends for a short chat message.

### What the caller must adjust

Some providers in the catalog refuse or misread a request that is valid in their format. Regent adjusts its requests for them, and a caller of the catalog must do the same:

| Provider | Adjustment |
|---|---|
| `deepseek` | Send the `reasoning_content` of earlier replies back on their assistant messages: for a request with `tools`, DeepSeek answers HTTP 400 without it. Regent puts a space where it is missing. |
| `glm`, `minimax`, `minimax-cn` | Move images out of a `tool_result` into the content of the same user message, after its `tool_result` blocks: inside one, they are dropped without an error. Leave out `context_management`, or the answer is HTTP 400. Send only your own tools, none of Anthropic's built-in ones such as `web_search_20250305`. |
| `minimax`, `minimax-cn` | Also give every tool the `type` `custom`: without a `type`, the answer is HTTP 400. Put `reasoning_content` on every assistant message; Regent puts a space where it is missing. Send `output_config` only to `MiniMax-M4`. |
| `openai` | Send `max_completion_tokens` instead of `max_tokens`, which current models refuse with HTTP 400. Send `stream: true`, as Regent always does. |
| `api-airforce` | Send `stream: true`, as Regent always does. |
| `groq` | Remove `reasoning_content`, `reasoning` and `reasoning_details` from assistant messages. |
| `mistral`, `cerebras` | The same as `groq`. Also leave out `client_metadata` and `stream_options`: the last chunk of a stream has the token usage without it. |
| `volcengine-ark` | Ask Kimi models for at most 32768 output tokens, and GLM-5 models for at most the model's own limit (`maxOutput` in `open-sse/providers/capabilities.js`). |
| `nvidia` | On assistant messages, send `reasoning_content`, never `reasoning`. Leave out `client_metadata`, `prompt_cache_key`, `service_tier`, `anthropic_beta`, `thinking_budget`, `user_id` and `custom_field`, and `thinking` for MiniMax models. In tool schemas, write limits such as `minimum` as numbers, not as text. |
| `kimchi` | Put the system prompt in `messages`, not in `system`. Leave out `anthropic_version`, `anthropic_beta`, `client_metadata`, `mcp_servers`, `stop_sequences`, `thinking` and `top_k`, every `cache_control`, the `signature` of content parts and the `reasoning_content` text of earlier replies. For models whose id starts with `kimi-`, send a single space as the `reasoning_content` of assistant messages with tool calls; Regent does so where the client sent none. For Claude models, also leave out `reasoning_effort` and `reasoning`. |
| `sensenova`, `sensenova-intl`, `opendesign-go` | Read the thinking from `reasoning` too: it can arrive there instead of in `reasoning_content`, in a streamed reply and, from `sensenova-intl`, in a whole one. |

These apply whichever provider the request goes to:

- **Claude models:** leave out `temperature`.
- **DeepSeek models:** put `reasoning_content` on every assistant message. Regent puts a space where it is missing. Give every tool a different name, or the answer is HTTP 400; Regent keeps the first of two tools with the same name.
- **Models whose id starts with `kimi-`, in upper or lower case:** put `reasoning_content` on assistant messages with tool calls. Regent puts a space where it is missing. For `kimchi`, its row above says what to send.
- **Chat Completions:** send `stream_options` only when you stream. Set `include_usage` in it, except for `mistral` and `cerebras`: most providers otherwise stream no token usage.

The table and the list are not complete. For example, Regent also fits thinking settings, tool choice and output limits to the single model, and removes images, audio and PDFs that the model can't read. The code is in `open-sse/`: `handlers/chatCore.js`, `translator/concerns/` (`modality.js`, `paramSupport.js`, `streamUsage.js`, `thinkingUnified.js`, `toolCall.js`), `translator/formats/claude.js`, `utils/reasoningContentInjector.js`, `utils/toolDeduper.js`, `executors/kimchi.js`, and `forceStream` and `quirks` in the registry entries.

## Claude Code requests

A Claude Code request is one sent to Claude with a subscription token, which `isClaudeSubscriptionToken` recognises. The library does these steps:

- **Tool names.** On a translated request to the `claude` provider, a tool without a `type` or with `type: "custom"` gets the suffix `_ide`, unless it has one of Claude Code's tool names. Anthropic's own tools, which have another `type` such as `bash_20250124`, keep their names. An earlier call, a tool reference in a tool result or a `tool_choice` gets the suffix only if the tool it names did. If the client sent at least one tool, the Claude Code tools it didn't send are added, marked unavailable. In a streamed reply, or a whole one in Claude's format, the library gives the client its own names back.
- **[Parameters](#parameters).** `cleanClaudeParameters` leaves out or changes sampling settings, thinking and a forced tool choice that don't go together.
- **[Identity prompt and user id](#identity-prompt-and-user-id).** `withClaudeIdentity` adds both. The user id holds the [account id](#account-id), which the caller looks up with a request the library builds.
- **[Signature](#signature).** `signClaudeRequest` puts Claude Code's billing header first in the system prompt.

Call them in the order of this list, with `withoutClaudeBillingHeader` before `withClaudeIdentity`. The other steps are JavaScript. [Claude Code requests](../open-sse/AGENTS.md#claude-code-requests) lists them and says where Regent calls the library.

### Parameters

`cleanClaudeParameters` takes the request and two facts about the model: `forcedToolChoice`, whether it accepts a forced tool choice, and `thinkingCanDisable`, whether its thinking can be turned off. Regent has both in `open-sse/providers/capabilities.js`.

- **Forced tool choice** (`any` or `tool`): if the model accepts none, it becomes `auto`. If it does and `thinking` is `enabled` or `adaptive`, `thinking` and `output_config.effort` are left out, or, on a model whose thinking can't be turned off, the choice becomes `auto`.
- **`top_k`** is always left out.
- **`top_p`** is left out beside a `temperature`, and below 0.95 while `thinking` is `enabled` or `adaptive`.

### Identity prompt and user id

`withClaudeIdentity` takes the request, a `connectionSeed`, the account id or `null`, and the conversation's session id:

- **Identity prompt:** `You are Claude Code, Anthropic's official CLI for Claude.` becomes the first block in `system`, unless the system prompt already contains `You are Claude Code` or `Claude Agent SDK`.
- **User id:** `metadata.user_id` becomes a JSON text with `device_id`, `account_uuid` and `session_id`. The session id in the client's user id wins over the one passed in if it is a UUID. If neither is, one is derived from the one passed in. The client's `parent_session_id` is kept if it is a UUID.
- **`connectionSeed`:** the device id is derived from it, and so is the account id if you pass `null`. Pass a value that stays the same for the account, as Regent does with its connection id, not the access token, which changes with every refresh.

`withMissingClaudeUserId` fills in a user id derived from the token, or only replaces a session id that isn't a UUID. Regent calls it on translated requests; a caller of `withClaudeIdentity` doesn't need it.

### Account id

`claudeProfileRequest` takes the access token, the CLI version and the entrypoint and returns the request for the account's profile, or `null` if the token isn't a subscription token. `claudeAccountIdIn` returns the account id from the parsed reply, or `null` if it has no valid one. In Kotlin, read the request's headers with `forEachHeader`: they hold the token, so the class has no property for them.

The library sends nothing and remembers nothing. For the result Regent gets, a caller must:

1. Send the profile request before the account's first chat request, through the same proxy and with a time limit.
2. Treat a timeout, a network error, an HTTP error and a reply that isn't a JSON object as a lookup without an id.
3. Keep the id for the account instead of asking before every request, and discard it when the user signs in again.
4. Send the chat request even if the lookup fails: pass `withClaudeIdentity` the last known id, or `null` if there is none.

[Account profile lookup](../open-sse/AGENTS.md#account-profile-lookup) has Regent's time limit and how often it asks.

### Signature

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
| `commonMain/` | The logic, for every target. `ProviderCatalog.kt` declares the catalog and its types; the build turns `resources/provider-catalog.json` into Kotlin code, so reading the catalog needs no file access. `ClaudeTools.kt` renames the tools. `ClaudeParameters.kt` cleans up the parameters. `ClaudeIdentity.kt` adds the identity prompt and the user id, and recognises a subscription token. `ClaudeProfile.kt` builds the account profile request and reads the account id from its reply. `ClaudeSignature.kt` signs the request, and adds, finds or removes a billing header; its xxHash64 is in `Hashes.kt`. `Json.kt` and `JavaScriptValues.kt` hold the JSON helpers and JavaScript's rules for whitespace and empty values. |
| `jsMain/` | What Regent imports: `Exports.kt` declares the exported functions and their types, `JsJson.kt` converts between JavaScript objects and Kotlin's `JsonObject`. SHA-256 comes from Node. In `Json.js.kt`, `toJsonText()` uses `JSON.stringify`, and `parsedJsonObject`, which reads the JSON text in a user id, uses `JSON.parse`. |
| `jvmMain/` | SHA-256 from the JDK. In `Json.jvm.kt`, `toJsonText()` writes what `JSON.stringify` would, and `parsedJsonObject` parses with `kotlinx.serialization`. |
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

`providers/src/commonTest/golden/claude-code/<part>/<case>.json` holds the input and the expected output of one step of a Claude Code request: tool names, signature, identity, messages, account profile request, headers, CLI version, sign-in and tokens. `tests/unit/claude-code-golden.test.js` runs every part. The Kotlin tests run what the library implements:

| Part | Kotlin test | What it checks |
|---|---|---|
| `tools-*` | `ClaudeToolsTest` | Every case. |
| `signature` | `ClaudeSignatureTest` | Every case. `sign-*`: the signed request. `finalize-*`: the request after parameter clean-up, identity and signature. With an API key, only the clean-up runs; for a third-party gateway, only the billing header is removed. |
| `identity` | `ClaudeIdentityTest` | Every case. `identify-*`: the identity prompt and the user id. `cloak-*`: the billing header and the user id of a translated request. |
| `messages` | `ClaudeParametersTest` | Only `parameters-*`: the cleaned parameters. `passthrough-*` and `translated-*` are JavaScript steps and run only in Vitest. |
| `profile-request` | `ClaudeProfileTest` | Every case. |

The other parts run only in Vitest.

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
