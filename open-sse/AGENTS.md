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

The [Kotlin library](../kotlin/README.md) renames a client's tools in the request, called from `translateRequest` in `translator/index.js`, and restores their names in the reply. It does so only for replies from the `claude` provider whose request renamed a tool, before any translation and for every client format: `handlers/chatCore/nonStreamingHandler.js` calls it for a whole reply, `utils/stream.js` on each chunk of a stream. `splitToolNameMap` in `utils/claudeToolNames.js` keeps those names from a second lookup: `restoreToolNames` in `utils/opencodeFingerprint.js` and `translator/response/claude-to-openai.js` restore only the names other providers' requests changed. In a whole reply, `restoreToolNames` runs before translation, except in `handlers/chatCore/sseToJsonHandler.js`, which builds the reply from a provider's stream and restores the names last. The rest is JavaScript:

- **Signature:** `utils/claudeFingerprint.js`, applied by `finalizeClaudeRequest` in `utils/claudeCloaking.js`.
- **Billing block and `metadata.user_id` of a translated request:** `applyCloaking` in `utils/claudeCloaking.js`, called by `prepareClaudeRequest` in `translator/formats/claude.js`, adds them where the request has none. In an existing `metadata.user_id` that holds JSON, it replaces a `session_id` that isn't a UUID with one derived from it.
- **Identity prompt, user id and account profile:** `utils/claudeIdentity.js`.
- **Message clean-up and cache markers:** `translator/formats/claude.js`. Request parameters: `sanitizeClaudeRequestParams` in `utils/claudeCloaking.js`.
- **Headers and CLI version:** `utils/claudeRequestHeaders.js`, `utils/claudeBeta.js`, `utils/claudeCliVersion.js`.
- **Sign-in and token refresh:** `../src/lib/oauth/providers/claude.js`, `services/tokenRefresh/providers.js`.

[Golden fixtures](../kotlin/README.md#golden-fixtures) hold the output of the library and of every JavaScript step above: a change to that output needs its fixtures updated.

## Conventions

- Config-driven and DRY, camelCase. Take values, models and role/block strings from `config/` and `translator/schema/` constants.
- Translation pivots through OpenAI as the intermediate format. A translator registered on an exact `source:target` pair (e.g. `claude:kiro`) runs as a **direct route**, skipping the lossy double hop.
- Translators self-register with `register(from, to, reqFn, resFn)` as an import side effect: a new file must be imported at the bottom of `translator/index.js`.

## How to add

- **Provider**: copy `providers/REGISTRY_TEMPLATE.js` to `providers/registry/{id}.js` and fill it in, models included. From the repo root, run `bun run registry:index` to regenerate `providers/registry/index.js`. Use `bun run registry:index --check` to detect a stale index.
- **Search provider**: omitting `searchConfig.trustBaseUrl` or setting it to `true` exempts the registry's `searchConfig.baseUrl` origin from public-address checks on the initial request and each redirect hop. Set it to `false` for a loopback or private fallback unless the operator configured the endpoint.
- **Executor** (for custom transport or authentication, even with OpenAI-format requests): subclass `BaseExecutor` (override `getBaseUrls`, `buildHeaders`, `buildUrl` or `execute`) and add it to the map in `executors/index.js`. `getExecutor` falls back to `DefaultExecutor`.
- **Translator**: add `request/` or `response/<from>-to-<to>.js` calling `register(...)`, then import it in `translator/index.js`. Reuse `schema/` and `concerns/` for parsing.

## Pitfalls

- The OpenAI bridge is lossy (thinking blocks, non-base64 images, tool ids, `is_error`): give fragile pairs a direct route.
- Binary and streaming-protocol upstreams (Kiro AWS EventStream, Cursor protobuf, CommandCode NDJSON) don't round-trip through OpenAI: handle them in their executor.
- Keep token savers **fail-open**: catch errors so the request continues. RTK edits messages in place; a later failure does not undo earlier edits. RTK skips `is_error` / `status: "error"` tool results to keep traces intact.
