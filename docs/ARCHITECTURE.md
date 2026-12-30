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
| `kotlin/providers/*` | [Kotlin library](../kotlin/README.md), compiled to JavaScript and imported as `@regent/providers`. For Claude Code requests, it cleans up the parameters, adds the identity prompt and the user id, builds the request that looks up the account id, signs the request and renames a client's tools. It restores the names in replies still in Claude's format. [Where it is called](../open-sse/AGENTS.md#claude-code-requests). |
| `open-sse/services/accountFallback.js`, `open-sse/config/errorConfig.js` | General error classification and cooldown rules. |
| `open-sse/services/combo.js` | Combo strategies and step fallback. |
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

In sequential fallback, a request-scoped error advances to the next step without waiting. For 502, 503 or 504 the combo waits only for a cooldown of 1–5,000 ms. A 30-second cooldown therefore causes no wait. If all steps fail, the first request-scoped gateway error takes precedence over the combined failure.

A combo in sequential fallback also tries its next model when a reply with status 200 holds only an error, for whole and streamed replies. It watches a stream for at most `EMPTY_PEEK_DEADLINE_MS` (15 seconds by default), so an error that arrives later doesn't make it try the next model. If no model answers, the client gets the last model's reply if that is a stream with status 200, and otherwise the first JSON reply with status 200, if there is one. Some clients get JSON [although they asked for a stream](../open-sse/AGENTS.md#whole-replies).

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
| `usageHistory`, `usageDaily` | usage rows per request, and daily totals. A row's `tokens` JSON also holds `web_search_requests`, the number of web searches a reply in Claude's format reported, if any. The README says [which ones add to the cost](../README.md#keys-pricing-and-budgets) |
| `requestDetails` | the bounded request log |
| `requestTraces` | routing traces, metadata only |
| `budgets`, `budgetAlerts` | spend budgets and the alerts sent |
| `pricePlans`, `apiKeyPlans` | price plans, and which plan each key has |

**Migrations.** Startup runs numbered migrations in order, each in a transaction, and records `_meta.schemaVersion`. It then adds missing schema declarations. An ordinary pre-schema backup is best effort. Steps that require a verified restore point stop startup if the backup fails. See [Upgrading](UPDATES.md) and [Encryption at rest](SECURITY.md#encryption-at-rest) for upgrade and key management instructions.

**JSON import.** On a fresh database without `db/.migrated-from-json`, `migrate.js` looks for `db.json`, `usage.json`, `disabledModels.json` and `request-details.json` in the data folder. It backs up the source files before import and leaves the originals in place. Treat those files as sensitive.

## Observability

- Console logs from `src/sse/utils/logger.js`, filtered by `LOG_LEVEL` (default `INFO`).
- `/api/usage/*` serves usage data. The Usage inspector uses routing traces.
- Setting `ENABLE_REQUEST_LOGS` overrides the dashboard's database request-detail switch, including when set to `false`. With `true`, file logs also capture requests and translations under `REQUEST_LOGS_DIR` (default `logs/` in the working directory). Treat these files as sensitive: header masking doesn't remove prompts from bodies.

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
| Outbound | `HTTP_PROXY`, `HTTPS_PROXY`, `ALL_PROXY`, `NO_PROXY` (and lowercase), `REGENT_TLS_ECDH_CURVE`, `REGENT_ALLOW_INSECURE_TLS` |
| Background jobs | `DISABLE_BACKGROUND_TOKEN_REFRESH`, `MODEL_CATALOG_SYNC=off`, `REGENT_UPDATE_CHECK=false` |
| Management | `REGENT_MANAGEMENT_KEY` (the `/v0/management` API), `SHUTDOWN_SECRET` (`/api/shutdown` returns 403 in production) |

Set a unique `INITIAL_PASSWORD` before starting the server. The fallback password is `123456`.
