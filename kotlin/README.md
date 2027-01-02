# Kotlin library

Regent's provider logic in Kotlin Multiplatform, for the JVM and JavaScript. Regent's server runs the JavaScript build and imports it as `@regent/providers`.

The library has these parts:

- **[Provider catalog](#provider-catalog):** the address, headers and models of Claude Code and of the providers that chat with only an API key. It is for Kotlin callers: the JavaScript build doesn't export it, and Regent reads its own registry.
- **[Claude Code requests](#claude-code-requests):** the messages, cache marks, tool names, parameters, identity, signature and headers of a request sent to Claude with a subscription token, and the lookups of its account id and of Claude Code's CLI version.
- **[Claude Code sign-in](#claude-code-sign-in):** the address of the sign-in page, the requests that exchange its code for tokens and refresh them, and the tokens in the replies.
- **[Kiro conversations](#kiro-conversations):** the tools and turns of a request to Kiro, in the form and order Kiro accepts.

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

Claude Code's entry (`claude`) takes a subscription token instead of an API key. Some of its `headers` depend on the request, so take them from [`claudeChatRequest`](#headers) instead. [Claude Code requests](#claude-code-requests) lists the other steps such a request needs.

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

- **[Messages and cache marks](#messages-and-cache-marks).** `cleanClaudeMessages` and `markClaudeCache` for a passed-through request, which Claude Code itself wrote, and `prepareTranslatedClaudeRequest` for a translated one, which comes from any other client.
- **Tool names.** On a translated request to the `claude` provider, a tool without a `type` or with `type: "custom"` gets the suffix `_ide`, unless it has one of Claude Code's tool names. Anthropic's own tools, which have another `type` such as `bash_20250124`, keep their names. An earlier call, a tool reference in a tool result or a `tool_choice` gets the suffix only if the tool it names did. If the client sent at least one tool, the Claude Code tools it didn't send are added, marked unavailable. In a streamed reply, or a whole one in Claude's format, the library gives the client its own names back.
- **[Parameters](#parameters).** `cleanClaudeParameters` leaves out or changes sampling settings, thinking and a forced tool choice that don't go together.
- **[Identity prompt and user id](#identity-prompt-and-user-id).** `withClaudeIdentity` adds both. The user id holds the [account id](#account-id), which the caller looks up with a request the library builds.
- **[Signature](#signature).** `signClaudeRequest` puts Claude Code's billing header first in the system prompt.
- **[Headers](#headers).** `claudeChatRequest` returns the address and headers for the signed request. They and the signature name the [CLI version](#cli-version), which the caller looks up with a request the library builds.

Call them in the order of this list. `signClaudeRequest` [removes a billing header](#removing-a-billing-header) the client sent, so call `withoutClaudeBillingHeader` yourself only for a request you don't sign. Regent does its other steps in JavaScript. [Claude Code requests](../open-sse/AGENTS.md#claude-code-requests) lists them and says where Regent calls the library.

### Messages and cache marks

These functions need no subscription token: Regent also calls them for requests with an API key. The `provider` they take is Regent's provider id, `claude` for Claude Code.

**A passed-through request** takes three calls:

1. `asksForOneHourClaudeCache(request)` on the client's request, before any change to it. It says whether the client asks for the 1-hour cache on its messages. Only Kotlin callers have it; Regent has its own copy in JavaScript.
2. `cleanClaudeMessages(request, provider, knownSignatures, reachesAnthropic)`:
   - It removes thinking that Claude didn't sign, calls to another provider's server tools with their results, and empty text and messages.
   - It keeps a `thinking` block without text only if Claude signed it, and only for `claude`, for `anthropic`, or with `reachesAnthropic` set to `true`. Pass `true` for a custom Anthropic provider (`anthropic-compatible-*`) at Anthropic's own address, `https://api.anthropic.com`. The default is `false`.
   - It keeps `system` messages only for the `claude` provider, on a model that takes them (`MODEL_TAKING_SYSTEM_MESSAGES` in `ClaudeMessages.kt`), in a request with a system prompt, at least one tool and a user message before the first `system` one. Otherwise it turns them into user text.
   - For Haiku models before version 5, or with no version in their id, it turns `adaptive` thinking into `enabled` and removes `output_config.effort`.
3. `markClaudeCache(request, asksForOneHour)`, after your own changes to the system prompt, tools and messages: a later change to them can make the cache miss.

**A translated request** takes one call, `prepareTranslatedClaudeRequest(request, provider, limits, memory)`, before the tools are renamed. `limits` is a `ClaudeModelLimits` with three values from `open-sse/providers/capabilities.js`: `maxOutput`, `forcedToolChoice`, and `thinkingOffType`, the `thinking` type to send instead of `disabled`, or `null`. The call fits `max_tokens`, `thinking` and a forced tool choice to the model, sets the cache marks and cleans up the messages:

- **Empty messages:** it removes each message without text, an image, a document, a `container_upload`, a tool call or a tool result, so also one that holds only thinking or server tool blocks. An assistant message at the end stays, and one with `redacted_thinking` that Claude signed keeps its thinking.
- **Order,** if more than one message is left: in an assistant message, only tool calls and thinking stay after the first tool call. Neighbouring messages of the same role are merged, with tool results first.
- **For `claude`,** it removes thinking that Claude didn't sign and puts [kept thinking](#kept-thinking) back.
- **For any other provider,** it removes `redacted_thinking` that Claude didn't sign and `thinking` blocks without text, and gives the remaining `thinking` blocks a placeholder signature. It also removes `custom` tools without a top-level `name` and tools with a `type` other than `custom` or `function`; a tool without a `type` stays.

**Both kinds:** if `thinking` is `enabled`, an assistant message that has a tool call but no thinking after the clean-up gets a placeholder block, also when the clean-up removed its thinking. In a translated request, this happens only while the last message is the user's. If the clean-up removed the user message at the end, a user message `Continue.` takes its place.

**Cache marks.** The last block of a `system` list and the last tool without `defer_loading: true` get a 1-hour mark. `prepareTranslatedClaudeRequest` first turns a `system` string that isn't blank into a list of one block, so it gets the mark too; `markClaudeCache` leaves a string as it is, without a mark. In the messages, the last assistant message gets a 5-minute mark, and so does the last message if it holds tool results or the client set `cache_control` on the request itself. If no assistant message can take a mark, `markClaudeCache` marks the last message that can.

- **The client's own marks** on message blocks are replaced. `markClaudeCache` keeps them instead if they and the first two make four or more. Marks inside a tool result's content stay, unless the client set `cache_control` on the request. If more than four marks remain, the first ones in the messages are removed.
- **One hour:** with `asksForOneHour`, `markClaudeCache` gives every mark in the messages one hour. If they have none, as when every `content` is a string, it first marks the last message, turning string content into a text block. `prepareTranslatedClaudeRequest` has no such option; Regent changes these marks [in JavaScript](../open-sse/AGENTS.md#claude-code-requests).

#### Kept thinking

Claude signs its thinking and expects it back with the tool calls it led to, but clients of other formats lose it. The library remembers nothing, so the caller keeps two things from Claude's replies and passes them in:

- **`knownSignatures`:** the `signature` of each `thinking` block and the `data` of each `redacted_thinking` block received from Claude. The library recognises Claude's signatures by their form, and accepts these whatever their form.
- **`replyByToolUseId`** (translated requests only, in a `ClaudeThinkingMemory` with `knownSignatures`): for the id of each `tool_use` block, the thinking of the whole reply it came in, as one `KeptClaudeThinking` per tool call with the unchanged blocks before that call. The library puts it back only while `thinking` is `enabled` or `adaptive`.

The result has the `request` and `unknownSignaturePrefixes`, the first four characters of each signature it didn't accept, for a log. `prepareTranslatedClaudeRequest` also returns `restoredThinking`, the thinking it put back. If Claude rejects that with HTTP 400, remove those blocks and send the request again, as Regent does.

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

#### Removing a billing header

`withoutClaudeBillingHeader` takes a request, `withoutClaudeBillingLines` a single text. Neither needs a subscription token.

- **Removed:** the billing lines at the start of a system text, which is `system` as a string or the `text` of one of its blocks. A billing line starts with `x-anthropic-billing-header:`, in upper or lower case. `withoutClaudeBillingHeader` also removes a request field named `x-anthropic-billing-header`.
- **Kept:** the instructions after those lines, in the same block with its other fields, such as `cache_control`. A billing line after any other line, even a blank one, stays too.
- **If only whitespace follows the billing lines,** the block is removed, and `system` with it if no block is left. `withoutClaudeBillingLines` returns an empty text.

### Headers

`claudeChatRequest` (Kotlin only) returns the method, the address and all headers of a chat request, or `null` if the token isn't a subscription token. As with the [account id](#account-id), read the headers with `forEachHeader`. Pass in:

- the access token, the model and the signed request: the flags and the session header depend on its fields;
- `clientHeaders`: the headers of the client whose request you pass on, or an empty map if your app wrote the request;
- `host`: a `ClaudeHost` with the platform and CPU as Node names them, such as `darwin` and `arm64`. A name the library doesn't know goes out as `Other::<platform>` or `other::<arch>`;
- the [CLI version](#cli-version), the same one as in the signature.

Send the text you signed as the body. The headers accept a reply compressed with `gzip`, `deflate`, `br` or `zstd`, so decode each of them if your HTTP client doesn't.

What the library decides per request:

- **Beta flags** (`Anthropic-Beta`): the flags the model, the request and a subscription token need, and every flag the client sent, with one exception: `redact-thinking-2026-02-12` is left out when Claude Code asks for readable thinking (`thinking.display` is `summarized` or `updates`).
- **Session:** with a subscription token, `x-claude-code-session-id` repeats the session id in the user id.
- **From Claude Code itself:** its beta flags come first, in its order, and its `x-client-request-id`, `x-claude-code-agent-id` and `x-claude-code-parent-agent-id` are passed on. `isFromClaudeCode` (Kotlin only) recognises such a request by all of these:
  - the header `x-app: cli`;
  - a `User-Agent` with `claude-cli/<x.y.z> (external, <entrypoint>`, where the entrypoint is `cli`, `sdk-cli`, `sdk-ts` or `claude-vscode`;
  - a billing header in the request, or both the flag `claude-code-20250219` and a user id with a session id.

Regent calls three JavaScript exports instead and sets the other headers itself, the one with the key or token included. `claudeCodeHeaders` returns the headers in this list, `Accept`, `Accept-Encoding` and the two for platform and CPU, also for a request with an API key. `customAnthropicHeaders`, for a custom Anthropic provider, returns only `Anthropic-Beta` and, at Anthropic's own address, `Accept` and `Accept-Encoding`. `clientBetaFlags`, for the `anthropic` provider (API key), returns no headers but a list of the client's beta flags, in the client's order and with the same exception.

### CLI version

The library sends nothing and remembers nothing here either. A caller must:

1. Send `claudeCliVersionRequest()`, which asks npm for Claude Code's latest release, with a time limit.
2. Pass the parsed reply to `claudeCliVersionIn` with the oldest version to use. It returns the newer of the two, or `null` if the reply has no version of the form `x.y.z`. The catalog's `User-Agent` for `claude` names the version Regent uses as the oldest.
3. Keep the version, and repeat the lookup from time to time. If one fails, use the last known version, or else the oldest.

`withClaudeCliVersion` replaces the version after `claude-cli/` in a header's value. `claudeChatRequest` already does that. [CLI version lookup](../open-sse/AGENTS.md#cli-version-lookup) says when Regent looks it up.

### When a new model needs a flag or a version

**A beta flag for the `claude` provider and for `claude-` models of custom Anthropic providers:**

1. Add it to `flagsNeeded` in `ClaudeBeta.kt` with its condition, in the place where Claude Code sends it. If the model needs an existing flag, change that flag's condition, such as `MODEL_WITH_TURN_CONTROL`.
2. Add a [fixture](#golden-fixtures) to `headers` for the model, with only its `input`.
3. Update the fixtures:

   ```bash
   bun run kotlin:build
   vp test run tests/unit/claude-code-golden.test.js -u
   ```

4. Read the diff. The flag must be in the new fixture and in every other one that meets its condition, and nothing else may change.
5. Check the result:

   ```bash
   vp test run tests/unit/claude-code-golden.test.js
   (cd kotlin && ./gradlew :providers:jvmTest --tests 'dev.marzahn.regent.providers.ClaudeHeadersTest')
   ```

**A beta flag for the `anthropic` provider** (API key): Regent sends the fixed `Anthropic-Beta` in `open-sse/providers/registry/anthropic.js` and the client's own flags, with the exception under [Headers](#headers), whatever the model. Add the flag there and to `anthropic` in `tests/__baseline__/providers-baseline.json`, then run:

```bash
bun run providers:catalog
bun run kotlin:build
vp test run tests/unit/provider-catalog.test.js
node tests/__baseline__/verify-providers.mjs
```

**A higher CLI version:** unless the version is pinned, Regent looks up the latest one. Until its first lookup succeeds, it sends `CLAUDE_CLI_VERSION` from `open-sse/providers/shared.js`. Raise that constant and the version that these files expect:

- `tests/unit/claude-headers-behaviour.test.js`
- `tests/unit/claude-cloaking.test.js`
- `tests/__baseline__/providers-baseline.json`, in the `User-Agent` of `claude`

Then run:

```bash
bun run providers:catalog
bun run kotlin:build
vp test run tests/unit/provider-catalog.test.js tests/unit/claude-headers-behaviour.test.js tests/unit/claude-cloaking.test.js
node tests/__baseline__/verify-providers.mjs
```

After either of the last two changes, commit the changed catalog too.

## Claude Code sign-in

The library builds the sign-in page's address and each request, and reads each reply. It sends nothing, and it stores neither secrets nor tokens. Send its requests with their `method`, `url`, `forEachHeader` and `body()`, through the account's proxy and with a time limit. Never log a body, a token, the code or the code verifier.

### Signing in

1. Make two random values with a cryptographic random source: a `codeVerifier` of 43 to 128 characters from `A-Z a-z 0-9 - . _ ~`, and a `state`. Keep both until the sign-in ends.
2. Open `claudeAuthorizeUrl(redirectUri, state, claudeCodeChallenge(codeVerifier))` in the user's browser. `claudeCodeChallenge` is Kotlin only; Regent makes the challenge in JavaScript.
3. Take the `code` from the redirect to your `redirectUri`, and stop if the `state` beside it isn't yours. A code the user pastes can have the form `code#state`. Compare its state the same way and pass the text on whole: step 4 splits it.
4. Send `claudeTokenExchangeRequest(pastedCode, redirectUri, codeVerifier, state)`, with the same `redirectUri` as in step 2. The state in the pasted code wins over the one passed in.
5. If the HTTP status is not 2xx, the sign-in was refused. Otherwise parse the reply as JSON, catch the error if it isn't any, and pass it to `claudeTokensIn`.
6. Store `accessToken`, `refreshToken` and the time the access token expires: the time of the reply plus `expiresIn`, which is in seconds.

`claudeTokensIn` returns `null` if the reply isn't a JSON object. Each text field of `ClaudeTokens` is `null` if the reply doesn't have it as text. `expiresIn` also accepts a number sent as text, such as `"28800"`, and is `null` if the value isn't a finite number. Treat a result without an `accessToken` as a failed sign-in.

### Refreshing the tokens

1. Before a request, refresh if the access token has expired or is about to. Also refresh after a reply with HTTP 401, then send that request once more.
2. Send `claudeTokenRefreshRequest(refreshToken)`. Run one refresh per account at a time and let other requests wait for its result: a reply can bring a new refresh token that replaces the old one. For the same reason, don't repeat a refresh that may have reached Claude.
3. Read the reply as in step 5 of the sign-in, but with `refreshedClaudeTokensIn(reply, refreshToken)`. It returns the refresh token passed in if the reply has none or isn't a JSON object. Its `scope` is always `null`.
4. Store both tokens and the expiry time before you use them. If there is no `accessToken`, keep what you had.
5. If the refresh token itself is refused, ask the user to sign in again.

## Kiro conversations

Kiro refuses a conversation whose turns don't alternate, or whose tool calls and results don't match. The library repairs such a conversation and describes its tools:

```kotlin
val tools = describeKiroTools(clientTools)
val conversation = orderKiroConversation(turns, modelId, tools)
if (conversation.problems.isNotEmpty()) return refuse(conversation.problems)
val conversationState = buildJsonObject {
  put("history", JsonArray(conversation.history))
  put("currentMessage", conversation.currentMessage)
}
```

The caller adds the other fields of the request, such as the conversation id. Kiro takes no separate system prompt: put it at the start of the first user turn's text before you order the turns. Where Regent's translators put system texts and the current time: [Kiro requests](../open-sse/AGENTS.md#kiro-requests).

### Tools

`describeKiroTools` takes the client's tools as JSON, in the format of Chat Completions (`function` with `name`, `description` and `parameters`) or of Claude (`name`, `description` and `input_schema`). It returns a `KiroTools`:

- **`specifications`:** the tools as Kiro takes them. `orderKiroConversation` puts them into the current message.
- **`originalNames`:** for each tool it renamed, the name sent and the client's own. Kiro calls a tool by the name sent, so put the client's name back into the reply.

What it changes:

- **Name:** every character other than `A-Z a-z 0-9 _ -` becomes `_`, and each `_` at the start or end is removed. A name has at most 64 characters. If two tools would get the same name, the later one ends in `_2`, `_3` and so on. A name with nothing left becomes `tool_` and the tool's position.
- **Description:** it is cut to 10,237 characters. A tool without one gets `Tool: ` and its name.
- **Schema:** `additionalProperties` and empty `required` lists are removed at every level. The top level always gets `type: "object"` and `properties`, and its `required` keeps only names that are in `properties`.
- **Left out:** a tool without a name, and a tool with the same name as an earlier one.

### Turns

`orderKiroConversation` takes the turns from the oldest to the one to answer, the model id and the described tools. Each turn is a JSON object with one of two fields:

| Field | Holds |
|---|---|
| `userInputMessage` | `content` (text), `images` and, in `userInputMessageContext`, `toolResults`. Make each image with `kiroImage(mimeType, base64)`. A tool result has the `toolUseId` of its call, a `status` (`success` or `error`) and `content`, a list of objects with a `text`. It holds only text, so put an image from a tool into the turn's `images`. |
| `assistantResponseMessage` | `content` (text) and `toolUses`, each with a `toolUseId`, the client's `name` for the tool and the `input`. A reply with kept thinking also has `reasoningContent`: either `reasoningText`, an object with the `text` and its `signature`, or `redactedContent`. The library passes it on unchanged. |

A turn with neither field, or with both, is left out. An empty list gives one user turn with the text `continue`.

It returns `history`, `currentMessage` and [`problems`](#problems). What it repairs:

- **Turns of the same role in a row** become one, with their texts, images, tool calls and tool results together. Other fields come from the first of these turns only, so the `reasoningContent` of a later reply is dropped.
- **A conversation that starts or ends with a reply** gets a user turn with the text `continue` before or after it.
- **A turn without text** gets one: `Tool results provided.` for a user turn with tool results, `continue` for any other user turn, and `...` for a reply. `emptyKiroTurnText` returns the first two.
- **A tool call** stays a call only if its result is in the next user turn, its tool is among the described ones, and its input is an object, the JSON text of an object, or missing. Otherwise the call, and its result if there is one, become text in their turns, such as `[Tool call: read_file({"path":"a.txt"})]` and `[Tool result: not found]`.
- **A tool result without its call** in the reply before it becomes text too, also in the first turn.
- **Call ids** keep only the characters allowed in tool names, and at most 64 of them. A repeated id gets `_2`, `_3` and so on, and an id with nothing left is replaced. The result gets the same id as its call.
- **Tool names** in calls become the names sent to Kiro.
- **A user turn without a `modelId`** gets the one passed in.

### Problems

`problems` names what Kiro would still refuse after the repairs, and is empty for a conversation you can send. Don't send one with problems: Regent answers the client with HTTP 400. A number is the turn's position, from 0:

| Problem | Meaning |
|---|---|
| `role:<n>` | The turn has the wrong role for its position. |
| `pair:<n>` | The reply's tool calls don't match the results in the turn after it. |
| `id:<n>` | A tool call has no id, or the id of an earlier call. |
| `spec:<n>` | A tool call names a tool that isn't described. |
| `orphan:0` | The first turn has tool results. |
| `current` | The last turn has no text. |

## Using the published library

Each Regent release publishes the library as `dev.marzahn.regent:providers:<x.y.z>`, under the release's version without the `v`. It has a JVM variant, for Java 17 or newer, and a JavaScript one. Gradle picks the one a target needs.

### Adding it to an app

In `settings.gradle.kts`:

```kotlin
dependencyResolutionManagement {
  repositories {
    maven("https://dev-marzahn.github.io/regent/maven") {
      content { includeGroup("dev.marzahn.regent") }
    }
    mavenCentral()
  }
}
```

In the module's `build.gradle.kts`, with the version of a [release](https://github.com/dev-marzahn/regent/releases):

```kotlin
dependencies {
  implementation("dev.marzahn.regent:providers:<x.y.z>")
}
```

### Checking its signature

Every published JAR, klib, POM and module file has a PGP signature beside it, in a file with `.asc` added to its name. To have Gradle check them:

1. Copy [`keys/regent-release.asc`](../keys/regent-release.asc) to `gradle/verification-keyring.keys` in the app.
2. Print the key's fingerprint, the long value in the first line that starts with `fpr`:

   ```bash
   gpg --show-keys --with-colons gradle/verification-keyring.keys
   ```

3. Create `gradle/verification-metadata.xml` with that fingerprint:

   ```xml
   <?xml version="1.0" encoding="UTF-8"?>
   <verification-metadata xmlns="https://schema.gradle.org/dependency-verification"
                          xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance"
                          xsi:schemaLocation="https://schema.gradle.org/dependency-verification https://schema.gradle.org/dependency-verification/dependency-verification-1.3.xsd">
      <configuration>
         <verify-metadata>true</verify-metadata>
         <verify-signatures>true</verify-signatures>
         <key-servers enabled="false"/>
         <trusted-artifacts>
            <trust group="^(?!dev\.marzahn\.regent$).*$" regex="true"/>
         </trusted-artifacts>
         <trusted-keys>
            <trusted-key id="<fingerprint>" group="dev.marzahn.regent"/>
         </trusted-keys>
      </configuration>
   </verification-metadata>
   ```

A changed or unsigned file of the library then fails the build with `Dependency verification failed`. A new version of the library needs no change to either file.

This `<trusted-artifacts>` rule leaves every other dependency unchecked. If the app already verifies its dependencies, leave that rule out: append the key to the app's keyring, set `<verify-signatures>` to `true` and add only the `<trusted-key>`.

### Falling back to JitPack

If GitHub Pages is down, [JitPack](https://jitpack.io) builds the same version from the release's tag. Replace the address in `settings.gradle.kts` with `https://jitpack.io` and keep the version as it is, without a `v`. JitPack serves no signatures, so a build that checks them also needs `--dependency-verification=off`, which turns the check off for every dependency. Go back to the first address when Pages is up again.

### Publishing it

A release publishes the library by itself: [Releasing](../CLAUDE.md#releasing) says how to check it and what to do when it fails. To see what a release would publish, from `kotlin/`:

```bash
./gradlew :providers:publishAllPublicationsToStagingRepository -Pversion=999.0.0
```

It writes the unsigned files to `providers/build/maven/` and sends nothing. `jitpack.yml` in the repo root is JitPack's build.

## Layout

The Gradle build has one module, `providers`. Under `providers/src/`:

| Path | Holds |
|---|---|
| `commonMain/` | The logic, for every target. `ProviderCatalog.kt` declares the catalog and its types; the build turns `resources/provider-catalog.json` into Kotlin code, so reading the catalog needs no file access. `ClaudeMessages.kt` cleans up a passed-through request. `ClaudeTranslated.kt` prepares a translated one, with its messages in `ClaudeTranslatedMessages.kt` and kept thinking in `ClaudeKeptThinking.kt`. `ClaudeThinkingSignature.kt` recognises Claude's signatures and holds the placeholder. `ClaudeCache.kt` decides where the cache marks go, `ClaudeCacheMarkers.kt` finds, sets and removes them, and `ClaudeBlocks.kt` has helpers for content blocks. `ClaudeTools.kt` renames the tools. `ClaudeParameters.kt` cleans up the parameters. `ClaudeIdentity.kt` adds the identity prompt and the user id, and recognises a subscription token. `ClaudeProfile.kt` builds the account profile request and reads the account id from its reply. `ClaudeSignature.kt` signs the request, and adds, finds or removes a billing header; its xxHash64 is in `Hashes.kt`. `ClaudeChatRequest.kt` puts the address and headers of a chat request together, `ClaudeHeaders.kt` builds the headers that depend on the request or the computer, and `ClaudeBeta.kt` picks the beta flags. `ClaudeChat.kt` recognises a request from Claude Code itself. `ClaudeCliVersion.kt` builds the npm request, reads its reply and puts the version into headers. `ClaudeSignIn.kt` builds the sign-in page's address and the token requests, and reads the tokens from their replies. `ClaudeHttpRequest.kt` is the type of the requests a caller sends. `KiroTools.kt` describes the tools for Kiro, and `KiroNames.kt` makes tool names and call ids that Kiro accepts and that differ from each other. `KiroTurns.kt` merges and fills the turns. `KiroConversation.kt` pairs tool calls with their results and finds the problems. `Json.kt` and `JavaScriptValues.kt` hold the JSON helpers and JavaScript's rules for whitespace and empty values. |
| `jsMain/` | What Regent imports: `Exports.kt` and, for Kiro, `KiroExports.kt` declare the exported functions and their types, `JsJson.kt` converts between JavaScript values and Kotlin's `JsonElement`. SHA-256 comes from Node. In `Json.js.kt`, `toJsonText()` uses `JSON.stringify`, and `parsedJsonObject`, which reads the JSON text in a user id or in the input of a tool call, uses `JSON.parse`. |
| `jvmMain/` | SHA-256 from the JDK. In `Json.jvm.kt`, `toJsonText()` writes what `JSON.stringify` would, and `parsedJsonObject` parses with `kotlinx.serialization`, but refuses literals such as `NaN` and raw control characters in strings, as `JSON.parse` does. |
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
vp test run tests/unit/kotlin-providers.test.js tests/unit/kotlin-providers-secrets.test.js tests/unit/claude-code-golden.test.js tests/unit/kiro-golden.test.js
```

`kotlin-providers-secrets.test.js` checks that no function exported to JavaScript leaks a token, a sign-in code or a code verifier. It fails for an export without an entry in `CALLS`. For functions only Kotlin has, and for the text of each class, `ClaudeSignInTest` has the same check: add one you create there.

## Golden fixtures

`providers/src/commonTest/golden/claude-code/<part>/<case>.json` holds the input and the expected output of one step of a Claude Code request or sign-in: tool names, signature, identity, messages, account profile request, headers, CLI version, sign-in page and tokens. `tests/unit/claude-code-golden.test.js` runs every part. The Kotlin tests run what the library implements:

| Part | Kotlin test | What it checks |
|---|---|---|
| `tools-*` | `ClaudeToolsTest` | Every case. |
| `signature` | `ClaudeSignatureTest` | Every case. `sign-*`: the signed request. `finalize-*`: the request after parameter clean-up, identity and signature. With an API key, only the clean-up runs; for a third-party gateway, only the billing header is removed. |
| `identity` | `ClaudeIdentityTest` | Every case. `identify-*`: the identity prompt and the user id. `cloak-*`: the billing header and the user id of a translated request. |
| `messages` | `ClaudeMessagesTest`, `ClaudeParametersTest` | Every case. `passthrough-*`: the cleaned messages with their cache marks. Its `input` can have a `baseUrl`, the address of a custom Anthropic provider. For Anthropic's own, write `https://api.anthropic.com/v1`, the only spelling the Kotlin test recognises. Without a `baseUrl`, a custom provider's case stands for another address than Anthropic's. `translated-*`: the prepared request and the thinking put back. `parameters-*`: the cleaned parameters, in `ClaudeParametersTest`. |
| `profile-request` | `ClaudeProfileTest` | Every case. |
| `headers` | `ClaudeHeadersTest` | Every case. For `claude` with a subscription token: all headers, in order. With an API key or for a custom Anthropic provider: only the headers the library builds. |
| `cli-version` | `ClaudeCliVersionTest` | Every case: the version put into the headers. |
| `sign-in` | `ClaudeSignInTest` | Every case: the code challenge and the sign-in page's address. |
| `token-exchange`, `token-refresh` | `ClaudeSignInTest` | Every case: the request and, for a reply with HTTP 200, its tokens. The outcome of a refusal and the text of an error are checked only in Vitest, because the caller decides them. |

`golden/kiro/<part>/<case>.json` holds the same for requests to Kiro, and `tests/unit/kiro-golden.test.js` runs every part:

| Part | Kotlin test | What it checks |
|---|---|---|
| `conversation` | `KiroConversationTest` | Every case: the ordered turns and their problems. |
| `tools` | `KiroConversationTest` | Every case: the specifications and the renamed tools. |
| `request-claude`, `request-chat` | None | The whole request Regent builds from a Claude or a Chat Completions request, and the renamed tools. Only Vitest runs them, because Regent's translators build the rest of the request. |

To add a case to a part:

1. Create `<part>/<case>.json` with only an `input` object. Take its fields from another case of that part. Use invented tokens and ids: the repo is public.
2. From the repo root, let the current code fill in `expected`. For a case in `golden/kiro/`, name `kiro-golden.test.js` instead:

   ```bash
   bun run kotlin:build
   vp test run tests/unit/claude-code-golden.test.js -u
   ```

3. Read the diff. `-u` accepts whatever the code does, for every fixture: check the new `expected` by hand, and check that no other fixture changed.
4. For a part with a Kotlin test, run the [Kotlin tests](#test) too.

After a deliberate change to the output, repeat steps 2 to 4. A new part also needs an entry in `PARTS` in the Vitest file that runs its folder.
