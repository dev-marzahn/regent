# open-sse

## Translated streaming chat

Follow `handleChatCore` in `handlers/chatCore.js` for this path. Native passthrough skips `translateRequest`. For non-streaming responses, see `handlers/chatCore/nonStreamingHandler.js`. Token savers below run when enabled and applicable:

1. **RTK before translate, for `cursor` only.** Cursor's translator rewrites `tool_result` into user text, so `rtk/index.js` `compressMessages` runs on the source body.
2. `translator/index.js` `translateRequest` (client format → provider format).
3. **Token savers on the translated body**: RTK for every other provider, `rtk/headroom.js` (external compress proxy), the `rtk/caveman.js`, `rtk/ponytail.js` and `rtk/customPrompt.js` system-prompt injectors, then `rtk/pxpipe.js`.
4. `executors/index.js` `getExecutor(provider)` → `executor.execute()` calls the upstream.
5. The response streams back through `translateResponse` (provider chunks → client format, via `utils/stream.js`).

## Directory map

- `config/` — constants and runtime config (`runtimeConfig.js`: timeouts, token limits; `*Constants.js`). `providerModels.js` and `providers.js` re-export the model and transport tables built from the provider registry.
- `providers/` — the provider registry: `registry/{id}.js` (one file per provider: transport, OAuth, models), `index.js` builds `PROVIDERS` and `PROVIDER_MODELS` from it, plus `capabilities.js` and `pricing.js`.
- `translator/` — format conversion: `request/` and `response/` (a file can register multiple format pairs), `schema/` (enums: `ROLE`, `CLAUDE_BLOCK`…), `concerns/` (logic shared across formats), `formats.js` (the `FORMATS` enum) and `formats/` (per-format helpers). `index.js` is the registry and entry.
- `executors/` — per-provider upstream call: `base.js` (`BaseExecutor`), `default.js` (`DefaultExecutor`), `index.js` maps provider IDs to executors.
- `handlers/` — per-modality cores (`chatCore.js`, `imageGenerationCore.js`, `embeddingsCore.js`, `ttsCore.js`, `sttCore.js`, `videoCore.js`, `search/`) and their sub-provider folders. `chatCore/` holds the streaming, non-streaming and SSE-to-JSON handlers.
- `rtk/` — token savers: `index.js` compresses `tool_result` content (OpenAI, Claude and Kiro shapes), `filters/` holds per-tool compressors picked by `autodetect.js`.
- `transformer/` — `responsesTransformer.js` (Chat Completions SSE → Responses API SSE), `streamToJsonConverter.js`.
- `shared/` — auth and identity shared across providers.
- `services/` — model resolution, account fallback, combos, token refresh, usage fetchers.
- `utils/` — streaming, SSE, errors, sessions, `proxyFetch.js` (patches global `fetch`), binary codecs.

## Claude Code requests

The [Kotlin library](../kotlin/README.md), imported as `@regent/providers`, does two steps:

- **Tool names:** the library renames a client's tools in the request, called from `translateRequest` in `translator/index.js`, and restores their names in the reply. It does so only for replies from the `claude` provider whose request renamed a tool, before any translation and for every client format: `handlers/chatCore/nonStreamingHandler.js` calls it for a whole reply, `utils/stream.js` on each chunk of a stream. `splitToolNameMap` in `utils/claudeToolNames.js` keeps those names from a second lookup: `restoreToolNames` in `utils/opencodeFingerprint.js` restores only the names other providers' requests changed. In a stream whose names the library doesn't restore, `restoreClientToolNames` in `utils/stream.js` calls `restoreToolNames` on each chunk as it comes in, before any translation. For a whole reply, `handlers/chatCore/nonStreamingHandler.js` calls `restoreToolNames` before any translation. `handlers/chatCore/sseToJsonHandler.js`, which collects a stream into a whole reply, calls it last, on the finished reply, in two cases: the provider streams the Responses format, or both the provider's stream and the client use Claude's format. For any other chat or Claude stream it calls it on the collected chat completion: after Claude's events became chat chunks, and before the conversion to a client format other than chat.
- **[Signature](../kotlin/README.md#signature):** `finalizeClaudeRequest` in `utils/claudeCloaking.js` calls `signClaudeRequest`. It is the last step of `transformRequest` in `executors/default.js`, for translated and passed-through requests. Regent signs only requests to the `claude` provider with a subscription token.

The rest is JavaScript:

- **Billing header and `metadata.user_id` of a translated request:** `applyCloaking` in `utils/claudeCloaking.js`, called by `prepareClaudeRequest` in `translator/formats/claude.js`, adds them where the request has none and the token is a subscription token. The library writes that header with the placeholder signature `cch=00000`; on a request to the `claude` provider, `finalizeClaudeRequest` replaces it with a signed one. In an existing `metadata.user_id` that holds JSON, `applyCloaking` replaces a `session_id` that isn't a UUID with one derived from it.
- **Identity prompt, user id and account profile:** `utils/claudeIdentity.js`.
- **Recognising a request from Claude Code itself:** `utils/claudeCodeDetection.js`, which asks the library whether the request has a billing header.
- **Message clean-up and cache markers:** `translator/formats/claude.js`. Request parameters: `sanitizeClaudeRequestParams` in `utils/claudeCloaking.js`.
- **Signed thinking of earlier replies:** `executors/claude.js` captures it with `services/claudeThinkingCapture.js` and keeps it in `services/claudeThinkingStore.js`, where `translator/formats/claude.js` looks it up. If Claude rejects restored thinking, the executor sends the request again without it.
- **Headers and CLI version:** `utils/claudeRequestHeaders.js`, `utils/claudeBeta.js`, `utils/claudeCliVersion.js`.
- **TLS connection and header order:** `services/claudeTlsClient.js` connects with Claude Code's TLS settings through the optional `wreq-js` package. `usesClaudeCodeWire` in `executors/default.js` picks it for requests to the `claude` provider at Anthropic's own address. Until `wreq-js` has loaded, and for a while after a certificate error, Regent uses its normal connection. `proxyAwareFetch` in `utils/proxyFetch.js` skips this client in two more cases: a connection with a relay proxy (Vercel, Cloudflare, Deno or Netlify) sends its requests to the relay over the normal connection, and one with "Browser TLS fingerprint" on and no HTTP proxy uses the browser's TLS settings.
- **Sign-in and token refresh:** `../src/lib/oauth/providers/claude.js`, `services/tokenRefresh/providers.js`.

[Golden fixtures](../kotlin/README.md#golden-fixtures) hold the output of the library and of the JavaScript steps above, except the TLS connection and header order, and the capture of thinking and the second request without it. A change to that output needs its fixtures updated.

## Conventions

- Config-driven and DRY, camelCase. Take values, models and role/block strings from `config/` and `translator/schema/` constants.
- Translation pivots through OpenAI as the intermediate format. A translator registered on an exact `source:target` pair (e.g. `claude:kiro`) runs as a **direct route**, skipping the lossy double hop.
- When a provider streams Claude's format and a Claude client wants a whole reply, `handlers/chatCore/claudeReplyFromSSE.js` builds the content blocks from the stream's own events, because the OpenAI bridge loses thinking signatures, `redacted_thinking` and the order of blocks. The cache-write breakdown (`usage.cache_creation`) also comes from those events; the rest of the reply comes through the bridge. `streamedFormat` in `handlers/chatCore/sseToJsonHandler.js` looks at the stream itself: chat chunks from a provider set to Claude's format are read as OpenAI chat.
- Translators self-register with `register(from, to, reqFn, resFn)` as an import side effect: a new file must be imported at the bottom of `translator/index.js`.

## How to add

- **Provider**: copy `providers/REGISTRY_TEMPLATE.js` to `providers/registry/{id}.js` and fill it in, models included. From the repo root, run `bun run registry:index` to regenerate `providers/registry/index.js`. Use `bun run registry:index --check` to detect a stale index.
- **Search provider**: omitting `searchConfig.trustBaseUrl` or setting it to `true` exempts the registry's `searchConfig.baseUrl` origin from public-address checks on the initial request and each redirect hop. Set it to `false` for a loopback or private fallback unless the operator configured the endpoint.
- **Executor** (for custom transport or authentication, even with OpenAI-format requests): subclass `BaseExecutor` (override `getBaseUrls`, `buildHeaders`, `buildUrl` or `execute`) and add it to the map in `executors/index.js`. `getExecutor` falls back to `DefaultExecutor`.
- **Translator**: add `request/` or `response/<from>-to-<to>.js` calling `register(...)`, then import it in `translator/index.js`. Reuse `schema/` and `concerns/` for parsing.

## Pitfalls

- The OpenAI bridge is lossy (thinking blocks, non-base64 images, tool ids, `is_error`): give fragile pairs a direct route.
- Decode an upstream's own wire protocol in its executor. The Kiro (AWS EventStream), Cursor (protobuf) and CommandCode (NDJSON) executors emit OpenAI chat chunks as SSE, or, for Cursor with `stream: false`, one chat completion as JSON. The handlers and `translateResponse` therefore receive OpenAI chat from them, not the upstream's frames.
- Keep token savers **fail-open**: catch errors so the request continues. RTK edits messages in place; a later failure does not undo earlier edits. RTK skips `is_error` / `status: "error"` tool results to keep traces intact.
