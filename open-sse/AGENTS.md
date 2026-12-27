# open-sse

## Translated streaming chat

Follow `handleChatCore` in `handlers/chatCore.js` for this path. Native passthrough skips `translateRequest`. [Whole replies](#whole-replies) covers the reply side when the client asked for no stream, or asked for one and the provider answers with JSON. Token savers below run when enabled and applicable:

1. **RTK before translate, for `cursor` only.** Cursor's translator rewrites `tool_result` into user text, so `rtk/index.js` `compressMessages` runs on the source body.
2. `translator/index.js` `translateRequest` (client format → provider format).
3. **Token savers on the translated body**: RTK for every other provider, `rtk/headroom.js` (external compress proxy), the `rtk/caveman.js`, `rtk/ponytail.js` and `rtk/customPrompt.js` system-prompt injectors, then `rtk/pxpipe.js`.
4. `executors/index.js` `getExecutor(provider)` → `executor.execute()` calls the upstream.
5. The response streams back through `translateResponse` (provider chunks → client format, via `utils/stream.js`).

## Whole replies

`handlers/chatCore/sseToJsonHandler.js` collects the event stream of a provider that always streams (`forceStream`) or answers in the Responses format, whether or not Regent asked for a stream. `handlers/chatCore/nonStreamingHandler.js` takes every other whole reply: JSON bodies, and event streams in other formats that the provider sent unasked. A JSON body or a Responses event stream already in the client's format needs no conversion. Every other reply goes through a chat completion, a Claude stream for a Claude client included: only its content blocks and cache-write breakdown come [from the stream's own events](#conventions).

1. **Read into a chat completion.** Finish reasons and token counts from Claude, Gemini, Ollama and the Responses format become OpenAI's here, whichever client the reply is for:
   - JSON body: `readAsChatCompletion` in `nonStreamingHandler.js`, with a branch per provider format. A body in a format without one is returned as it came.
   - Responses reply: `chatReplyFromResponses` in `handlers/chatCore/clientReply.js`, for both handlers. It decides how much of the text and reasoning the client gets, as described below, and `translator/concerns/responsesBody.js` builds the chat completion. For a JSON body, `readAsChatCompletion` calls it. For an event stream, `sseToJsonHandler.js` first collects the stream with `transformer/streamToJsonConverter.js`.
   - Any other event stream: `parseSSEToOpenAIResponse` in `sseToJsonHandler.js`. `streamedFormat` in `handlers/chatCore/unaskedStream.js` looks at the events themselves: a provider set to Claude's format or one of Gemini's (Gemini CLI, Antigravity and Vertex included) may send its own events or chat chunks. Every other stream is read as chat chunks.
2. **Converted for the client:** `chatReplyForClient` in `clientReply.js` picks the conversion for both handlers, whichever format the provider answered in.
   - Claude client: `translator/concerns/claudeMessage.js`.
   - Responses client: `handlers/chatCore/responsesReply.js`.
   - Antigravity client: `openAICompletionToAntigravity` in `translator/response/openai-to-antigravity.js`.
   - Gemini client (`/v1beta/models/`) and Ollama client (`/v1/api/chat`): the handlers return the chat completion, and the client's route converts it, with `geminiChatReply` in `translator/concerns/geminiReply.js` or `transformToOllama` in `utils/ollamaTransform.js`.
   - Every other client gets the chat completion.

**Whether an Antigravity client gets a whole reply** depends only on whether it accepts only JSON (`acceptsOnlyJson` in `handlers/chatCore.js`), whichever format the provider answers in and whether or not it always streams. If it does, `resolveClientStreamIntent` in the same file counts the request as non-streaming and the client gets a whole reply. Every other Antigravity client gets a stream, except in the two cases of the next paragraph: a provider that answers a streaming request with JSON, and image models.

**A streaming client whose provider answers with JSON** gets the converted reply replayed as a stream, images included, by `handlers/chatCore/jsonToSSE.js`. An Antigravity client gets it as JSON, and so does any client that sends a Gemini body to `/v1/chat/completions`. For an image model on `antigravity` or `gemini-cli`, `chatCore.js` asks for a whole reply even when the client wants a stream, and doesn't replay it.

**Images.** Regent reads them from chat and Gemini replies; the other formats' readers in step 1 skip them. `clientReadsImages` in `handlers/chatCore/clientEndpoint.js` is true for Gemini, Ollama and Antigravity clients and reaches the readers as `keepImages`. With it, a Gemini reply's images go into the chat completion's `message.images`, where a chat reply already has its own. Without it, they become Markdown in the text. Step 2 then passes on what is in `message.images`:

- Gemini and Antigravity clients: an `inlineData` part for each image, after the text (`translator/concerns/imageParts.js`).
- Ollama client: base64 in the message's `images`.
- Claude and Responses clients: Markdown in a text block of its own, with a link for an `http` or `https` address (`translator/concerns/imageMarkdown.js`). An image it can't write as Markdown is dropped.
- Chat client: `message.images` as the provider sent it.

For Gemini, Ollama and Antigravity clients, an image that isn't an `image/*` data URI with valid base64, such as a link, becomes the line `[Image left out: it can't be passed on in this reply.]` (`translator/concerns/leftOutImages.cjs`). Regent never fetches the link.

**Thinking beside an answer:** `stripAnsweredReasoning` in `handlers/chatCore/reasoning.js` keeps the chat completion's `reasoning_content` for Claude, Responses, Antigravity and Gemini clients and drops it for chat and Ollama clients.

**What a client gets of a Responses reply.** A Responses client gets the reply unconverted. For the others, `chatReplyFromResponses` decides:

- **Reasoning:** Claude, Antigravity and Gemini clients get it, unless the request sets `thinking.display` to `omitted` (`clientReadsResponsesReasoning` in `reasoning.js`). Every other client gets none, even when the reply has no text.
- **Text of a reply with several messages**, such as one before and one after a tool call: Gemini and Antigravity clients get the text of every message, joined (`isGeminiFamilyClient` in `clientEndpoint.js`). Every other client gets only the last message that has text.

A request with a Gemini body to `/v1/chat/completions` counts as a Gemini client for the text, but not for the reasoning, and its whole reply from a Responses provider is a chat completion. When the provider always streams, it gets a stream even if it accepts only JSON.

## Directory map

- `config/` — constants and runtime config (`runtimeConfig.js`: timeouts, token limits; `*Constants.js`). `providerModels.js` and `providers.js` re-export the model and transport tables built from the provider registry.
- `providers/` — the provider registry: `registry/{id}.js` (one file per provider: transport, OAuth, models), `index.js` builds `PROVIDERS` and `PROVIDER_MODELS` from it, plus `capabilities.js` and `pricing.js`.
- `translator/` — format conversion: `request/` and `response/` (a file can register multiple format pairs), `schema/` (enums: `ROLE`, `CLAUDE_BLOCK`…), `concerns/` (logic shared across formats), `formats.js` (the `FORMATS` enum) and `formats/` (per-format helpers). `index.js` is the registry and entry.
- `executors/` — per-provider upstream call: `base.js` (`BaseExecutor`), `default.js` (`DefaultExecutor`), `index.js` maps provider IDs to executors.
- `handlers/` — per-modality cores (`chatCore.js`, `imageGenerationCore.js`, `embeddingsCore.js`, `ttsCore.js`, `sttCore.js`, `videoCore.js`, `systemoneCore.js`, `search/`, `fetch/`) and their sub-provider folders. `chatCore/` holds the streaming, non-streaming and SSE-to-JSON handlers.
- `rtk/` — token savers: `index.js` compresses tool results (OpenAI chat, Responses, Claude and Kiro shapes), `filters/` holds per-tool compressors picked by `autodetect.js`.
- `transformer/` — `responsesTransformer.js` (Chat Completions SSE → Responses API SSE), `streamToJsonConverter.js`.
- `shared/` — auth and identity shared across providers.
- `services/` — model resolution, account fallback, combos, token refresh, usage fetchers.
- `utils/` — streaming, SSE, errors, sessions, `proxyFetch.js` (patches global `fetch`), binary codecs.

## Claude Code requests

The [Kotlin library](../kotlin/README.md), imported as `@regent/providers`, does two steps:

- **Tool names:** the library renames a client's tools in a translated request to the `claude` provider with a subscription token, called from `translateRequest` in `translator/index.js`, and restores their names in replies from the `claude` provider, before any translation. `utils/stream.js` calls it on each chunk of a stream, for every client format. `handlers/chatCore/nonStreamingHandler.js` calls it on a whole reply only when the body itself is in Claude's format. A Claude stream collected into a chat completion for another client goes through `restoreToolNames` instead, the [restore step for other providers](#renamed-and-custom-tools). `splitToolNameMap` in `utils/claudeToolNames.js` tells the library's renames from the others.
- **[Signature](../kotlin/README.md#signature):** `finalizeClaudeRequest` in `utils/claudeCloaking.js` calls `signClaudeRequest`. It is the last step of `transformRequest` in `executors/default.js`, for translated and passed-through requests. Regent signs only requests with a subscription token to the `claude` provider, or to an `anthropic-compatible-*` one whose base URL is Anthropic's own address or empty.

The rest is JavaScript:

- **Billing header and `metadata.user_id` of a translated request:** `applyCloaking` in `utils/claudeCloaking.js`, called by `prepareClaudeRequest` in `translator/formats/claude.js`, adds them where the request has none and the token is a subscription token. The library writes that header with the placeholder signature `cch=00000`; on a request Regent signs, `finalizeClaudeRequest` replaces it with a signed one. In an existing `metadata.user_id` that holds JSON, `applyCloaking` replaces a `session_id` that isn't a UUID with one derived from it.
- **Identity prompt, user id and account profile:** `utils/claudeIdentity.js`.
- **Recognising a request from Claude Code itself:** `utils/claudeCodeDetection.js`, from the request's headers, its `metadata.user_id` and whether it has a billing header, which it asks the library.
- **Message clean-up and cache markers:** `translator/formats/claude.js`. Request parameters: `prepareClaudeRequest` in the same file and `sanitizeClaudeRequestParams` in `utils/claudeCloaking.js`.
- **Signed thinking of earlier replies:** `executors/claude.js` captures it with `services/claudeThinkingCapture.js` and keeps it in `services/claudeThinkingStore.js`, where `translator/formats/claude.js` looks it up. If Claude rejects restored thinking, the executor sends the request again without it.
- **Headers and CLI version:** `utils/claudeRequestHeaders.js`, `utils/claudeBeta.js`, `utils/claudeCliVersion.js`.
- **TLS connection and header order:** `services/claudeTlsClient.js` connects with Claude Code's TLS settings through the optional `wreq-js` package. `usesClaudeCodeWire` in `executors/default.js` picks it for requests to the `claude` provider at Anthropic's own address. Until `wreq-js` has loaded, and for a while after a certificate error, Regent uses its normal connection. `proxyAwareFetch` in `utils/proxyFetch.js` skips this client in two more cases: a connection with a relay proxy (Vercel, Cloudflare, Deno or Netlify) sends its requests to the relay over the normal connection, and one with "Browser TLS fingerprint" on and no HTTP proxy uses the browser's TLS settings.
- **Sign-in and token refresh:** `../src/lib/oauth/providers/claude.js`, `services/tokenRefresh/providers.js`.

[Golden fixtures](../kotlin/README.md#golden-fixtures) hold the output of the library and of the JavaScript steps above, except the TLS connection and header order, and the capture of thinking and the second request without it. A change to that output needs its fixtures updated.

## Renamed and custom tools

Some providers refuse certain tool names or the `custom` tool type, so Regent changes those tools in the request. The reply handlers undo only the changes that were recorded: the name first, then the kind, because they look up custom tools by the client's names.

- **Names:** a request translator records its renames by setting `_toolNameMap` on the translated body, as Kiro's (`translator/request/openai-to-kiro.js` and `claude-to-kiro.js`), Gemini's and the Responses one do. `handlers/chatCore.js` passes that map to `recordRenamedToolNames` in `utils/opencodeFingerprint.js` before the executor runs, and an executor adds its own renames with the same call. A tool renamed by both still maps to the client's name. `chatCore.js` reads the finished map after the last attempt, retries included, and `restoreToolNames` in `utils/opencodeFingerprint.js` puts the client's names back:
  - Stream: `restoreClientToolNames` in `utils/stream.js` restores them in each chunk, before any translation.
  - Whole reply: `handlers/chatCore/nonStreamingHandler.js` restores them before any translation. In a stream sent unasked, it restores them once the stream is collected, before converting the reply to the client's format.
  - Stream of a provider that always streams or answers in the Responses format: `handlers/chatCore/sseToJsonHandler.js` restores them in the collected chat completion, before converting that to the client's format. It restores them in the finished reply in two cases: a Responses stream for a Responses client, which isn't converted, and a Claude stream for a Claude client, whose content comes from the stream's own events.
- **Names Gemini refuses:** `sanitizeGeminiFunctionName` in `translator/request/openai-to-gemini.js` replaces the refused characters, cuts a long name and ends the result in a hash of the original, so two tools don't end up with the same name. `withClientToolNames` records the change. Every request converted to the `gemini`, `gemini-cli`, `vertex` or `antigravity` format goes through this translator, whichever provider it is for, and so do Zed's Gemini models.
- **Names over 128 characters in a Responses request:** `shortenToolNames` in `utils/customTools.js` trims surrounding spaces and ends a longer name in a hash of the full one, so two long names that start the same stay apart. It gives earlier calls and `tool_choice` the same names, and returns the renames. The tools inside a `namespace` tool are included, but the namespace's own name is not. Who calls it depends on the client:
  - Client with another format, except for the next case: `translator/request/openai-responses.js` builds the Responses request from chat `messages`, into which other formats are converted first. It calls `shortenToolNames` and sets `_toolNameMap`, whichever provider the request is for. GitHub Copilot's `/responses` requests and Zed's OpenAI models go through this translator too.
    - The request carries a chat or Claude client's tool choice, converted by `responsesToolChoice` in `utils/customTools.js`: `auto`, `none` or `required` (Claude's `any`), or a forced tool as `{ type, name }` with the type and name it is declared under. A custom tool declared in the chat format's nested shape (`custom: { name }`) is first converted to the Responses shape by `responsesCustomTool` in the same file.
    - The translator leaves the choice out if the request declares no tools, if the forced tool is not a declared function or custom tool (one inside a `namespace` tool doesn't count), or if the choice has another shape, such as `allowed_tools` or a hosted tool. An executor can [change or drop it](#how-to-add) after that.
  - Request to `/v1/chat/completions` with an `input` array, as Cursor CLI sends: Regent treats it as OpenAI chat, but the same translator passes its tools, earlier calls and `tool_choice` through unchanged and sets no `_toolNameMap`. Only an executor that calls `sendShortToolNames` shortens and records the names.
  - Responses client, provider set to the Responses format: no translator runs, so the executor calls `sendShortToolNames`, which also records the renames. The Codex and Grok CLI executors do. OpenCode Zen's does for every model it sends in the Responses format, although it converts only Muse Spark's tools with `normalizeResponsesTools`. OpenCode Go's and OpenCode Free's do only for the models whose tools they convert with their own `normalizeResponsesTools`. In every other case the provider gets the client's names unchanged.
- **Devin CLI:** `executors/devin-cli.js` adds an `mcp_` prefix to every name, one that already starts with `mcp_` included, and removes one prefix from each call itself. It has nothing to record.
- **Some renames are not recorded**, so the client gets the changed name back:
  - `normalizeResponsesTools` in the OpenCode executors turns a `namespace` tool into a function without the tools inside it, trims its name and cuts it at 128 characters without a hash.
  - `executors/antigravity.js` changes the names in a request that arrives in Antigravity's own format: it replaces refused characters, puts `_` before a name that doesn't start with a letter or `_`, and cuts the result at 64 characters without a hash. Of two tools that end up with the same name, only the first is sent.
- **Custom tools of a Responses client, provider with another format:** `translator/request/openai-responses.js` declares each one as a function with one text `input`. The conversion back to the Responses format turns a call into a `custom_tool_call` item if it carries the client's name for the tool. A call whose rename was not recorded comes back as a `function_call`.
- **Custom tools when client and provider both speak the Responses format:** no translator converts the tools. An executor whose provider takes only function tools must call `sendCustomToolsAsFunctions` in `utils/customTools.js`, as Grok CLI's does, and the OpenCode ones for the models whose tools they convert with `normalizeResponsesTools`. `sendCustomToolsAsFunctions` makes the same declaration, turns earlier custom calls and their outputs into function ones, and records which tools were custom, by the client's names. In the reply, `restoreCustomToolCalls` turns the calls back in a whole reply (both handlers above) and `customToolEventRestorer` in a stream (`utils/stream.js`). Other function calls stay `function_call`.

## Conventions

- Config-driven and DRY, camelCase. Take values, models and role/block strings from `config/` and `translator/schema/` constants.
- Translation pivots through OpenAI as the intermediate format. A translator registered on an exact `source:target` pair (e.g. `claude:kiro`) runs as a **direct route**, skipping the lossy double hop.
- When a provider streams Claude's format and a Claude client wants a whole reply, `handlers/chatCore/claudeReplyFromSSE.js` builds the content blocks from the stream's own events, because the OpenAI bridge loses thinking signatures, `redacted_thinking` and the order of blocks. The cache-write breakdown (`usage.cache_creation`) also comes from those events; the rest of the reply comes through the bridge.
- Translators self-register with `register(from, to, reqFn, resFn)` as an import side effect: a new file must be imported at the bottom of `translator/index.js`.

## How to add

- **Provider**: copy `providers/REGISTRY_TEMPLATE.js` to `providers/registry/{id}.js` and fill it in, models included. From the repo root, run `bun run registry:index` to regenerate `providers/registry/index.js`. Use `bun run registry:index --check` to detect a stale index.
  - After adding, changing or removing a provider, run `bun run providers:catalog` and commit the Kotlin library's [provider catalog](../kotlin/README.md#updating-the-catalog) if it changed. The fast test `tests/unit/provider-catalog.test.js` fails while the catalog is stale.
  - If that test fails because an entry's address, headers or body differ from what Regent sends, the provider needs its executor: add it to `NEEDS_ITS_EXECUTOR` in `scripts/provider-catalog.mjs` with the reason, and run the command again. If Regent only adds an optional field to the body, add the field to `OPTIONAL_FIELDS_REGENT_ADDS` in the test instead.
  - If Regent adjusts requests for a provider in the catalog, add the adjustment to [What the caller must adjust](../kotlin/README.md#what-the-caller-must-adjust).
- **Search provider**: omitting `searchConfig.trustBaseUrl` or setting it to `true` exempts the registry's `searchConfig.baseUrl` origin from public-address checks on the initial request and each redirect hop. Set it to `false` for a loopback or private fallback unless the operator configured the endpoint.
- **Executor** (for custom transport or authentication, even with OpenAI-format requests): subclass `BaseExecutor` (override `getBaseUrls`, `buildHeaders`, `buildUrl`, `transformRequest` or `execute`) and add it to the map in `executors/index.js`. `getExecutor` falls back to `DefaultExecutor`.
  - If the provider speaks the Responses format but takes only function tools, call `sendCustomToolsAsFunctions(out, body)` in `transformRequest`, before any step that filters, cleans up or renames tools. `out` is the body to send, which the call edits. `body` is the object `transformRequest` received: `handlers/chatCore.js` finds the custom tools' names by that object, so an `execute` override must pass it on uncopied. The reply side needs no code in the executor.
  - If the executor renames tools itself, call `recordRenamedToolNames(body, map)` after that, with a `Map` from the name sent to the name it replaced. Rename the same tools in `tool_choice` and in earlier calls too, or the request names tools the provider was not sent: for chat and Responses bodies, `retargetToolChoice(out, map)` and `aliasHistoryToolCalls(out, map)` in `utils/opencodeFingerprint.js` do it. In a Responses body, `aliasHistoryToolCalls` renames only `function_call` items. It covers earlier custom calls once `sendCustomToolsAsFunctions` has turned them into function calls; if the provider takes custom tools, rename the `custom_tool_call` items in the executor. Put the changed names in new tool objects: when the request needs no translation, every account tried for it gets the client's own objects, so after an edit in place the next account sees the changed name and records nothing. [Renamed and custom tools](#renamed-and-custom-tools) says how both come back.
  - If the provider speaks the Responses format and refuses tool names over 128 characters, call `sendShortToolNames(out, body)` from `utils/customTools.js`, with the same two objects. It shortens the names in declarations, earlier calls and `tool_choice`, puts them in new objects and records them. Call it after `sendCustomToolsAsFunctions`, which must see the client's names, and after any step that turns another kind of tool into a function, as `normalizeGrokCliTools` in `executors/grok-cli.js` does with a namespace. Such a step must not shorten names itself, because that change would not be recorded.
  - If the provider refuses a tool choice, change or delete `tool_choice` in the executor, not in a translator: requests that no translator converts reach the executor too. `dropToolChoiceRefusedByFreeTier` in `utils/opencodeFingerprint.js` is an example, called by OpenCode Free's executor, and by OpenCode Zen's for free models. It deletes `none`, and every choice for the models in `forceAutoToolChoiceModels` (`providers/registry/opencode.js`).
  - If the executor of a Responses provider filters tools, delete a forced choice whose tool it removed, as `normalizeCodexTools` in `executors/codex.js` does for functions, then call `dropToolChoiceWithoutTools(out)` from `utils/customTools.js`, which deletes any choice once no tool is left. If the executor adds tools of its own afterwards, keep `none`, as OpenCode Zen's does for Muse Spark, or the model may call those.
  - If the executor calls a request translator directly, `handlers/chatCore.js` never sees the `_toolNameMap` that translator sets. Take it off the translated body, so it isn't sent to the provider, and pass it on with `recordRenamedToolNames(body, _toolNameMap)`, as `executors/zed.js` does, and `executors/github.js` for `/responses`. `body` is again the object `execute` received.
- **Translator**: add `request/` or `response/<from>-to-<to>.js` calling `register(...)`, then import it in `translator/index.js`. Reuse `schema/` and `concerns/` for parsing. If a request translator renames tools, set `_toolNameMap` on the body it returns: a `Map` from the name sent to the client's name.
- **Provider format**: a response translator covers streams only. For [whole replies](#whole-replies), unless the executor already emits OpenAI chat:
  - Add a branch to `readAsChatCompletion` in `handlers/chatCore/nonStreamingHandler.js`.
  - If the format has its own finish reasons, map them in `toOpenAIFinish` (`translator/concerns/finishReason.js`) and have the branch set `finish_reason` with `finishInOpenAITerms` (`handlers/chatCore/openAITerms.js`). Without that, no client is told in its own terms that a reply was cut off.
  - If the format has its own token count fields, add them to `USAGE_EXTRACTORS` in `translator/concerns/usage.js` and have the branch set `usage` with `toOpenAIUsage`.
  - If the provider can answer with an event stream in its own format, add a row to `STREAM_BY_FORMAT` in `handlers/chatCore/unaskedStream.js`.
  - If the format's replies can hold images, [Gemini, Ollama and Antigravity clients](#whole-replies) get them only from `message.images`. When `keepImages` is true, have the branch put each one there as an `image_url` block with a data URI. When it is false, have it add `embeddedImageMarkdown` (`translator/concerns/imageMarkdown.js`) to the text. For an event stream, have the response translator emit them in `delta.images`, in a chunk without text, reasoning or tool calls, as `geminiToOpenAIResponse` (`translator/response/gemini-to-openai.js`) does: `withImagesAsMarkdown` replaces the whole delta, so anything beside the images is lost. Have the row's `toChatChunks` apply `withImagesAsMarkdown` unless its third argument, `keepImages`, is true, as `geminiEventToChatChunks` does.
  - The conversion for the client needs no change.

## Pitfalls

- The OpenAI bridge is lossy (thinking blocks, non-base64 images, tool ids, `is_error`): give fragile pairs a direct route.
- Decode an upstream's own wire protocol in its executor. The Kiro (AWS EventStream), Cursor (protobuf) and CommandCode (NDJSON) executors emit OpenAI chat chunks as SSE, or, for Cursor with `stream: false`, one chat completion as JSON. The handlers and `translateResponse` therefore receive OpenAI chat from them, not the upstream's frames.
- Keep token savers **fail-open**: catch errors so the request continues. RTK edits messages in place; a later failure does not undo earlier edits. RTK skips `is_error` / `status: "error"` tool results to keep traces intact.
