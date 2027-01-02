# Architecture

Elizabeth's Proxy (`regent`) serves an OpenAI-compatible gateway and a dashboard from the same Next.js process. They share a SQLite database for configuration, accounts and usage. Some routing decisions depend on process memory, so a restart can change which provider answers the next turn of a conversation.

## Modules

| Path | Role |
|---|---|
| `src/app/api/v1/*`, `src/app/api/v1beta/*` | Gateway routes. `next.config.mjs` rewrites `/v1/*` to `/api/v1/*` and `/v1beta/*` to `/api/v1beta/*`. |
| `src/app/api/*` (the rest) | Management and support routes. Check `src/dashboardGuard.js` for public exceptions such as `/api/health` and `/api/auth/login`. |
| `src/sse/handlers/chat.js` | Gateway entry: key checks, budget, request pipelines, combo expansion, the account loop. |
| `open-sse/handlers/chatCore.js` | One account's request: format detection, translation, executor dispatch, token refresh and stream setup. |
| `open-sse/executors/*` | `index.js` selects a registered executor even for some OpenAI-compatible providers, such as `bedrock-xai`. Unregistered providers use `default.js`. |
| `open-sse/translator/*` | A translator registered for the exact format pair takes precedence over conversion through OpenAI. |
| `kotlin/providers/*` | [Kotlin library](../kotlin/README.md), compiled to JavaScript and imported as `@regent/providers`. For Claude Code requests, it cleans up the messages and parameters, sets the cache marks, adds the identity prompt and the user id, builds the requests that look up the account id and the CLI version, signs the request, builds its headers and beta flags, and renames a client's tools. It restores the names in replies still in Claude's format. It also builds the address and requests of Claude Code's sign-in and token refresh, and reads the tokens from the replies. For Kiro requests, it describes the tools and repairs the order of the conversation. Where it is called: [Claude Code](../open-sse/AGENTS.md#claude-code-requests), [Kiro](../open-sse/AGENTS.md#kiro-requests). |
| `open-sse/services/accountFallback.js`, `open-sse/config/errorConfig.js` | General error classification and cooldown rules. |
| `open-sse/services/combo.js` | Combo strategies and step fallback. |
| `sealed-server/*` | The [decryption server](../sealed-server/README.md) for [encrypted custom endpoints](SECURITY.md#encrypted-custom-endpoints). Regent imports its `protocol.js`, the only file that encrypts and decrypts requests: `open-sse/utils/sealedFetch.js` wraps the upstream `fetch` with it. `open-sse/utils/sealedEndpoint.js` decides what may be saved, and `src/sse/services/encryptedCombo.js` whether a request may reach an encrypted endpoint and which fallback models it may use. |
| `src/lib/db/*` | Persistence (below). |

[`open-sse/AGENTS.md`](../open-sse/AGENTS.md) explains how to add a provider, executor or translator.

## Request lifecycle

For `POST /v1/chat/completions`:

1. `handleChat` parses the body, handles the `combo/` prefix and `[1m]` context marker, checks API key requirements, model access and budgets, and applies [request pipelines](../REQUEST_PIPELINES.md).
2. **Ask all** sends the combo's own list to `handleFusionChat`. For other combos and single models, if no candidate meets the hard capability requirements, the capacity adapter prepends eligible pool models. With none eligible the list stays intact. A combo or an augmented single model goes to `handleComboChat`.
3. For each chosen model, `handleSingleModelChat` calls `getProviderCredentials` to pick an account, checks for [token refresh](#oauth-and-token-refresh) and calls `handleChatCore`.
4. The core determines the source and target formats. Cursor runs RTK before translation to catch tool results before they become user text. The core translates the request unless it can pass it through. It applies the remaining enabled transformations, including RTK for other providers, to the resulting body before calling the executor.
5. The gateway returns a stream or JSON in the client's format and records usage.

## Fallback

An account failure can send the same model to another account. A step failure can send the request to another model. The distinction matters for a request-scoped error: switching accounts won't help, but another model might accept the request.

`checkFallbackError` checks message rules before status codes. For example, quota wording can trigger backoff. The status rules back off on 429, impose fixed cooldowns for 401, 402, 403 and 404, and treat other 4xx responses as request-scoped. Provider rules can override this: a Claude 429 without unified rate-limit headers is request-scoped.

`src/sse/services/auth.js` applies provider reset times in preference to backoff. A lock normally covers one model on one account. GitHub monthly limits and Claude subscription windows can lock the whole account. With no active account the gateway can return 404; with all accounts cooling down it can return 503 with `Retry-After`.

In sequential fallback, a request-scoped error advances to the next step without waiting. When a step has failed with 502, 503 or 504, after its [retries](#retries-and-the-startup-wait), the combo waits only for a cooldown of 1–5,000 ms. A 30-second cooldown therefore causes no wait. If all steps fail, the first request-scoped gateway error takes precedence over the combined failure.

A combo in sequential fallback also tries its next model when a reply with status 200 holds only an error, for whole and streamed replies. It watches a stream for at most `EMPTY_PEEK_DEADLINE_MS` (15 seconds by default), so an error that arrives later doesn't make it try the next model. If no model answers, the client gets the last model's reply if that is a stream with status 200, and otherwise the first JSON reply with status 200, if there is one. Some clients get JSON [although they asked for a stream](../open-sse/AGENTS.md#whole-replies).

### Retries and the startup wait

Before Regent tries another account or combo step, it can send the request to the same account again. The defaults are in `DEFAULT_RETRY_CONFIG` (`open-sse/config/runtimeConfig.js`): three retries 3 seconds apart after a 502 or a network error, three 2 seconds apart after a 503, and two 3 seconds apart after a 504. A provider's registry entry can change them, and some executors have retries of their own. A failed encryption or decryption isn't retried on the same account.

A custom OpenAI-compatible or Anthropic-compatible endpoint can have a **Startup wait** (`startupWaitSeconds`, up to 600), for a server that answers 503 while it starts. It covers chat requests in every client format, not embeddings or media. `open-sse/executors/startupWait.js` applies it:

- **Retries:** the wait replaces the usual retries of a 503. It starts at the first 503. Regent pauses 5 seconds between tries, and less near the end, down to 2 seconds. Every try sends the whole request again, and none starts after the wait is over. A 502, a 504 or a network error keeps its usual retries.
- **When the wait is over:** the last 503 counts as a failure of the account, which goes on cooldown for that model, normally for 30 seconds. A request for a single model gets a 503 with the server's message if no other key answers. During the cooldown, further requests for the model get a 503 at once, without a wait, if the endpoint has no other key.
- **Several keys:** the endpoint's keys share one wait per request. If the first key gets only 503s until the wait is over, each remaining key gets one try, without retries of a 503.
- **Combos:** the next step starts only after the wait is over, and each step has a wait of its own. **Ask all** runs its members in parallel and by default drops a member after 90 seconds, or 8 seconds after two others have answered. That ends the member's wait too. The request that writes the final answer, to the judge or [to a single member](#combo-strategies), has a full wait of its own, without these two limits.
- **Cancelling:** when the client disconnects, the pause between two tries ends at once and Regent sends no further try, to this account, another one or the next combo step. That also holds for the usual retries. A try already sent isn't cancelled, with one exception: the parallel requests of an **Ask all** combo to members that are models, not combos. The request that writes its final answer isn't part of the exception.

#### How long clients and proxies wait

During a startup wait the client gets nothing, not even response headers. That way Regent can still return a 503 or move on to the next combo step. The client and every proxy in front of Regent must therefore allow a silent connection for the whole wait, plus the time the model needs to begin its answer, or to finish it if the client didn't ask for a stream. If the client gives up earlier, the wait ends, and a request it sends again starts a new one.

| Client or proxy | Default limit | To change it |
|---|---|---|
| nginx | [60 seconds](https://nginx.org/en/docs/http/ngx_http_proxy_module.html#proxy_read_timeout) | `proxy_read_timeout` |
| Cloudflare, tunnels to a public hostname included | [125 seconds](https://developers.cloudflare.com/fundamentals/reference/connection-limits/), then status 524 | Enterprise zones only |
| Caddy | [none](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy) | |
| Claude Code | [5 to 6 minutes](https://code.claude.com/docs/en/network-config#streaming-idle-watchdogs) | `CLAUDE_STREAM_IDLE_TIMEOUT_MS` (v2.1.328 or later), and `API_TIMEOUT_MS` for 10 minutes or more |
| Codex | [5 minutes](https://github.com/openai/codex/blob/main/codex-rs/model-provider-info/src/lib.rs) | `stream_idle_timeout_ms` of the provider in `config.toml` |
| `fetch` in Node.js | [5 minutes](https://github.com/nodejs/undici/blob/main/docs/docs/api/Client.md) | `headersTimeout` of an undici dispatcher |
| OpenAI and Anthropic SDKs for Python | 10 minutes ([OpenAI](https://github.com/openai/openai-python/blob/main/src/openai/_constants.py), [Anthropic](https://github.com/anthropics/anthropic-sdk-python/blob/main/src/anthropic/_constants.py)) | `timeout` |
| OpenAI and Anthropic SDKs for TypeScript | 10 minutes ([OpenAI](https://github.com/openai/openai-node/blob/master/src/client.ts), [Anthropic](https://github.com/anthropics/anthropic-sdk-typescript/blob/main/src/client.ts)), but on Node.js the 5 minutes of `fetch` come first | `timeout`, and on Node.js the limit of `fetch` too |

### Combo strategies

Set per combo on the Combos page (`settings.comboStrategies[name].fallbackStrategy`); `settings.comboStrategy` is the default, and without either, **In order**.

| Mode | Starting preference |
|---|---|
| In order (`fallback`) | Top to bottom. |
| Take turns (`round-robin`) | Rotates the start, `comboStickyRoundRobinLimit` requests per step. |
| Per chat (`per-chat`) | Ranks steps by a hash of the conversation key and step. Without a key, uses Take turns. |
| Smart (`smart`) | A router model chooses a step. **Re-check** lets it reconsider a conversation's choice, **Lock** reuses the choice without asking the router, and **Every message** routes each turn. |
| Ask all (`fusion`) | Runs panel members in parallel. A judge combines multiple answers. A single member or a single successful answer skips the judge. |

These preferences don't guarantee execution order. Readiness checks can move steps with no available account to the end. Capability checks can promote a model that supports the input. A failed Smart choice can lose its lock.

- **After a fallback** (`stickAfterFallback`, In order and Per chat): *Stay* prefers the step that answered; *Go back up* prefers the original order. Defaults: Stay for Per chat, Go back up for In order. `open-sse/services/comboAffinity.js` keeps this preference in memory.
- **Conversation key:** `src/sse/services/cacheAffinity.js` hashes the first available identifier: a recognized session header, `prompt_cache_key`, then a session ID from metadata. Otherwise it uses a digest of the system text and first user message if available. Combo affinity chooses a step; account affinity can then select an account within its provider.
- **`combo/<name>`** requires a combo with a nonempty model list or returns 404. A matching nonempty combo takes precedence over a bare model name.
- **Response model:** a successful combo response, whatever the strategy, reports the model string the client sent (`combo/<name>` or the bare name, with any `[1m]` marker) rather than the upstream model that answered. That is `model` in JSON responses and OpenAI stream chunks, `message.model` in a Claude `message_start` event and `response.model` in Responses API events; Gemini-format responses keep the upstream model in `modelVersion`. Claude Code compares a reply's model with the one it asked for: a match keeps earlier replies' thinking, and with it the prompt cache. Usage rows and request logs record the provider and model that served the request, and routing traces the provider and model of each attempt; usage rows also keep the requested name. A single-model request reports the upstream model, also when the capacity adapter switches it to another model.

## OAuth and token refresh

The dashboard signs an account in through `src/app/api/oauth/[provider]/[action]/route.js` (authorize and exchange, or device code and poll) or a provider's own route under `src/app/api/oauth/<provider>/` (imports, social sign-in, personal tokens). **Sign-in** under [How to add](../open-sse/AGENTS.md#how-to-add) says how its errors keep secrets out of the log and the dashboard. `POST /api/providers/[id]/test` checks a stored connection.

- **Before an attempt:** `checkAndRefreshToken` in `src/sse/services/tokenRefresh.js` checks for a newer `lastRefreshAt` and a different stored refresh token before adopting another request's credentials. It checks expiry against the provider's refresh window.
- **After a 401 or 403:** `handleChatCore` skips refresh for `noAuth` executors. Otherwise it retries the upstream call after refresh returns an access token or Copilot token.
- **In the background:** `src/sse/services/backgroundTokenRefresh.js` checks eligible accounts every five minutes. It uses the larger of 30 minutes and the provider's refresh window. `DISABLE_BACKGROUND_TOKEN_REFRESH=true` turns it off.
- **When a refresh is sent again:** this covers requests that send an account's refresh token, which the service may replace. It doesn't cover getting a Copilot token with the GitHub token, getting a Google token with a Vertex key, or a refresh that is part of a sign-in, except the import of a Kiro token. Each refresh gets a connection of its own, never one that an earlier request left open. What happens after a failure depends on how far it got:
  - **It could not have been sent** (the connection was refused, the name didn't resolve), or the service answered with an error: after a 401 or 403, chat, embeddings and images call the refresh up to three times (`refreshWithRetry`). They stop at the first failure of a strict proxy. A provider whose refresh goes through `dedupRefresh` sends it once, because the next calls get the first one's result for ten seconds.
  - **It was sent, but no whole answer came back:** the service may already have replaced the refresh token, and some services sign the account out when a replaced token is used. So `sendRefreshOnce` in `open-sse/utils/proxyScope.js` holds that token back for ten seconds, whoever asks. In a handler wrapped in `asOneRequest`, a token whose refresh broke after the request started stays held back for the rest of that request (Regent remembers it for at least a day), whichever request, combo step or account copy sent it. That includes work still running after the answer, such as a fusion model that was too slow. The handlers in `src/sse/handlers/` that refresh sign-ins are wrapped, and so are the routes for an account's usage and Codex reset credits. The stored tokens stay as they are. After that, the next request, background check or connection test can send the token.

## Persistence

`src/lib/db/` holds the database layer; `src/lib/localDb.js` and `src/lib/usageDb.js` re-export `src/lib/db/index.js`. Per-entity code is in `src/lib/db/repos/*`.

**Data folder.** The default is `~/.regent` (`%APPDATA%\regent` on Windows). If the current folder is absent, `src/lib/appDir.cjs` tries to rename the legacy `~/.9router` folder (`%APPDATA%\9router` on Windows) and uses it if the current folder remains absent. `DATA_DIR` overrides the default. `src/lib/dataDir.js` ignores a Unix path on Windows and falls back on `EACCES` or `EPERM` from directory creation. It rethrows other creation errors and doesn't test writes to an existing folder.

Protect the whole data folder. These entries can appear on first run or as you use the corresponding feature:

| Path | Holds |
|---|---|
| `db/data.sqlite` | gateway and dashboard database (see **Driver** below for side files) |
| `credentials.key` | [credential encryption key](SECURITY.md#encryption-at-rest) when `CREDENTIALS_KEY` is unset |
| `machine-id` | persistent machine identifier |
| `auth/cli-secret` | secret for CLI authentication |
| `connect.env` | server URL and plaintext dashboard password if you opt in to [`--save`](../cli/README.md#other-options) with `regent connect` |
| `cli-tool-values.json` | salted fingerprints of the values **CLI Tools** and `regent connect` wrote to a tool's config, so [**Disconnect** and `--reset`](clients/README.md#what-disconnect-removes) can recognise them, and, as plain text, the OpenCode and Open Claw model names and the Cowork settings (provider, models, runtime flags, approvals, `deploymentMode`) that connecting replaced, so they can come back. It never holds a key. Written to both `~/.regent` and `DATA_DIR` when they differ, so the launcher and the dashboard share it; the newest entry for a config file decides |
| `cli-tool-backups.json` | paths of the tool config files that **Restore previous** can bring back |
| `logs/mitm/` | MITM request and response dumps, separate from the [request logs](#observability) |
| `mitm/` | MITM state, including the root CA certificate and private key once generated |
| `model-catalog.json`, `model-catalog-raw.json` | synced model metadata and prices, and a trimmed copy of the source catalog, respectively |
| `db/backups/` | automatic backups; pruning keeps the newest three |
| `db/pinned-backups/` | restore points excluded from automatic pruning |
| `jwt-secret` | the dashboard session secret when `JWT_SECRET` is unset |
| `launcher.pid` | temporary CLI launch record: launcher and server PIDs, port and executable name. The launcher removes its record on normal exit. |

**Driver.** `src/lib/db/driver.js` tries `bun:sqlite` then `sql.js` on Bun. On Node it tries `better-sqlite3` (skipped on Node 24 and later), `node:sqlite`, then `sql.js`. Initialization fails if none loads. File-backed drivers use WAL with `-wal` and `-shm` side files. `sql.js` keeps the database in memory, batches file exports with a 100 ms delay and flushes on close. A hard kill can lose pending writes.

**Schema.** Read `src/lib/db/schema.js` together with `src/lib/db/migrations/`. Migrations 002–004 create the trace, budget and price plan tables.

| Table | Holds |
|---|---|
| `_meta` | schema version, app version |
| `settings` | one row of dashboard settings |
| `providerConnections` | provider accounts: auth type, tokens or API key, status, cooldowns |
| `providerNodes` | custom OpenAI-compatible, Anthropic-compatible and embedding providers |
| `proxyPools` | outbound proxy pools |
| `apiKeys` | client API keys, their model access and limits |
| `combos` | combos and their steps |
| `kv` | small scoped maps: `modelAliases`, `customModels`, `mitmAlias`, `pricing`, `disabledModels` |
| `usageHistory`, `usageDaily` | usage rows per request, and daily totals. A row's `tokens` JSON also holds `web_search_requests`, the number of web searches a reply in Claude's format reported, if any. The README says [which ones add to the cost](../README.md#keys-pricing-and-budgets). For a transcription it holds what the provider reported: `seconds`, the length of the audio, and `audio_input_tokens`, the part of the prompt tokens that is audio |
| `requestDetails` | the bounded request log |
| `requestTraces` | routing traces, metadata only |
| `budgets`, `budgetAlerts` | spend budgets and the alerts sent |
| `pricePlans`, `apiKeyPlans` | price plans, and which plan each key has |

**Migrations.** Startup runs numbered migrations in order, each in a transaction, and records `_meta.schemaVersion`. It then adds missing schema declarations. An ordinary pre-schema backup is best effort. Steps that require a verified restore point stop startup if the backup fails. See [Upgrading](UPDATES.md) and [Encryption at rest](SECURITY.md#encryption-at-rest) for upgrade and key management instructions.

**JSON import.** On a fresh database without `db/.migrated-from-json`, `migrate.js` looks for `db.json`, `usage.json`, `disabledModels.json` and `request-details.json` in the data folder. It backs up the source files before import and leaves the originals in place. Treat those files as sensitive.

## Observability

- Console logs from `src/sse/utils/logger.js`, filtered by `LOG_LEVEL` (default `INFO`).
- `/api/usage/*` serves usage data. The Usage inspector uses routing traces.
- Setting `ENABLE_REQUEST_LOGS` overrides the dashboard's database request-detail switch, including when set to `false`. With `true`, file logs also capture requests and translations under `REQUEST_LOGS_DIR` (default `logs/` in the working directory). Treat these files as sensitive: header masking doesn't remove prompts from bodies. Neither place gets the content of [requests to encrypted endpoints](SECURITY.md#what-regent-saves).

## Security

See the [security model](SECURITY.md) for dashboard access and outbound URL checks. `custom-server.js` handles client IP forwarding.

## Environment

[`.env.example`](../.env.example) gives sample values for a subset of these settings.

| Area | Variables |
|---|---|
| Auth | `JWT_SECRET`, `INITIAL_PASSWORD`, `AUTH_COOKIE_SECURE`, `MACHINE_ID_SALT` |
| Storage and encryption | `DATA_DIR`, `CREDENTIALS_KEY`, `CREDENTIALS_KEY_PREVIOUS` |
| Server and hosts | `PORT`, `HOSTNAME`, `NODE_ENV`, `BASE_URL`, `NEXT_PUBLIC_BASE_URL`, `ALLOWED_HOSTS`, `TRUSTED_PROXIES`, `TRUST_PROXY` |
| Logging | `LOG_LEVEL`, `ENABLE_REQUEST_LOGS`, `REQUEST_LOGS_DIR`, `OBSERVABILITY_ENABLED`, `OBSERVABILITY_MAX_RECORDS`, `OBSERVABILITY_BATCH_SIZE`, `OBSERVABILITY_FLUSH_INTERVAL_MS`, `OBSERVABILITY_MAX_JSON_SIZE` |
| Outbound | `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY` (and lowercase), `REGENT_TLS_ECDH_CURVE`, `REGENT_ALLOW_INSECURE_TLS`, [`CLAUDE_CLI_VERSION`](SECURITY.md#outbound-connections) |
| Background jobs | `DISABLE_BACKGROUND_TOKEN_REFRESH`, `MODEL_CATALOG_SYNC=off`, `REGENT_UPDATE_CHECK=false` |
| Management | `REGENT_MANAGEMENT_KEY` (the `/v0/management` API), `SHUTDOWN_SECRET` (`/api/shutdown` returns 403 in production) |

Set a unique `INITIAL_PASSWORD` before starting the server. The fallback password is `123456`.
