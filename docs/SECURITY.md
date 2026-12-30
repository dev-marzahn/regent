# Security

What Elizabeth's Proxy (`regent`) protects, how each boundary is enforced in the server, and what stays your responsibility.

## Encryption at rest

Provider credentials and server secrets stored in SQLite are encrypted with **AES-256-GCM** using a versioned envelope (`enc:v1:<keyId>:<iv>:<tag>:<ciphertext>`) with a random 12-byte IV per value. Each ciphertext's additional authenticated data (AAD) binds it to its table, column, row ID, and JSON path, so a value copied into another row or field fails authentication.

- **What is encrypted:** every secret-named field (`apiKey`, `*Token`, `*Secret`, `password`, `cookie`, `authorization`, and related keys) across `providerConnections`, `proxyPools`, and `settings`, plus proxy URLs (which may contain `user:pass`), the redeploy webhook URL, the encrypted MITM sudo password, and AWS access key IDs.
- **Key management:** the server loads a 32-byte key from `CREDENTIALS_KEY` (64 hex characters or 43 base64/base64url characters with an optional trailing `=`; weak keys with fewer than 16 distinct bytes are rejected) or, if unset, from `DATA_DIR/credentials.key`. In file mode, a first start with an unencrypted database and no key file creates `credentials.key` with mode `0600`. The key is never stored inside SQLite.
- **Fail-closed startup:** if the database already holds encrypted values and the matching key is missing or wrong, the server refuses to start rather than generating a new key or falling back to plaintext.
- **Rotation:** stop the server. In a shell at the repo root, export the server's actual `DATA_DIR`. Export its current `CREDENTIALS_KEY` for environment mode or unset it for file mode. Run `vp run rotate-credentials-key`. In key-file mode (when `CREDENTIALS_KEY` is unset), the script appends the current key to `DATA_DIR/credentials.key.previous` and writes a new `DATA_DIR/credentials.key`. In env mode (when `CREDENTIALS_KEY` is set), it writes a new key to `DATA_DIR/credentials.key.new-<ts>` (mode `0600`) for you to set as `CREDENTIALS_KEY` while putting the old key in `CREDENTIALS_KEY_PREVIOUS`. On the next start, all stored credentials are re-encrypted under the new key, and SQLite runs `VACUUM` and `PRAGMA wal_checkpoint(TRUNCATE)` so old plaintext or ciphertext pages are cleared from the database file and WAL; in env mode, delete the `.new-<ts>` file and remove `CREDENTIALS_KEY_PREVIOUS` once that start succeeds (keep the old key only alongside older backups).
- **Back up the key with the database:** without `credentials.key` (or your `CREDENTIALS_KEY`), stored credentials cannot be decrypted.

### What is not encrypted at rest

- Client API keys in the `apiKeys` table (used to authenticate callers on `/v1/*` and `/customer`).
- The JSON database export (`GET /api/settings/database`), which holds decrypted provider, proxy and settings credentials (such as the OIDC client secret), client API keys and the dashboard password hash, and requires re-entering the dashboard password (or presenting the local CLI token). Server-managed secrets (redeploy webhook URL/token, SMTP password, Resend key) are omitted from exports, and importing one keeps those already on the target.
- Full backups (`GET /api/settings/backup`): the archive itself isn't encrypted. [Upgrading](UPDATES.md#upgrading) says what it holds.
- The source files of a [JSON import](ARCHITECTURE.md#persistence) and their backup copies, which hold provider credentials in plaintext. Delete them once you have checked the import.
- Pinned pre-encryption restore points left on disk for downgrade recovery.
- Tool configuration files written to your home directory by the **CLI Tools** page.

## Encrypted custom endpoints

A custom endpoint can have a [public key](../sealed-server/README.md#set-the-public-key-in-regent). Regent then encrypts the body of every chat and embeddings request just before sending it, and only a [decryption server](../sealed-server/README.md) with the private key can read it. That server encrypts the replies, streamed ones piece by piece.

- **Scheme:** HPKE (RFC 9180) with X25519, HKDF-SHA256 and AES-256-GCM, through the npm package [`hpke`](https://www.npmjs.com/package/hpke). Each request has a fresh key, and the key of its reply is derived from it. A changed, reordered, missing or cut-off piece of a reply is an error.
- **Keys:** you make the pair on your server. Regent stores only the public key, unencrypted.
- **Failures:** if the encryption or decryption fails, or a successful reply arrives unencrypted, the request to the endpoint fails. Regent never sends it there in plaintext. If the failure puts the account on [cooldown](ARCHITECTURE.md#fallback), clients get `Error text not saved: the endpoint is encrypted` instead of the cause until the cooldown ends.

### What the encryption doesn't hide

- **From the upstream host:** it can read its container's memory and disk, and with them the private key and the decrypted requests. It also sees the web address, the headers with the endpoint's API key, the time and size of each request and reply, and the list of models.
- **On the machine running Regent:** requests and replies are in plaintext there. If the token saver Headroom is on, its server gets the messages in plaintext too.
- **From a combo's other models:** its other steps, the **Ask all** judge and the **Smart** router model read the prompt or the replies if their endpoint has no key. The fallback models for images, PDFs, audio and video skip an encrypted endpoint, and every combo that contains one, unless the fallback model's endpoint has a key too.
- **Repeated requests:** the decryption server doesn't refuse repeats. The host can send a captured request again, and your model answers it again. The host can't read the reply without the private key.
- **A lost or leaked private key:** [make a new pair](../sealed-server/README.md#make-a-new-key-pair) and set the new public key in Regent. Whoever has the old private key can also decrypt the requests and replies they recorded earlier.

### What Regent saves

Regent saves no prompt, reply or error text of a request to an encrypted endpoint, in the database or in log files. The same goes for every request to a combo that contains one as a step, judge or router model, whichever model answers. Usage rows and routing traces stay, with the model, tokens, cost, time and status.

## SSRF guard

The server uses different checks for different outbound requests:

1. **Literal host and IP check:** blocks `localhost`, `ip6-localhost`, `ip6-loopback`, `.internal`, `.local`, `.localhost` (including trailing-dot forms), private/reserved IPv4 ranges (`0.0.0.0/8`, `10.0.0.0/8`, `100.64.0.0/10`, `127.0.0.0/8`, `169.254.0.0/16`, `172.16.0.0/12`, `192.168.0.0/16`), and private/reserved IPv6 ranges (`::`, `::1`, `fe80::/10`, `fc00::/7`). For IPv4-mapped, NAT64 (`64:ff9b::/96`) and IPv4-compatible addresses, the guard checks the embedded IPv4 address against the IPv4 blocklist.
2. **DNS resolution:** `assertPublicUrlResolved` adds a DNS lookup and rejects a target if any answer falls in a blocked range. A failed lookup alone does not block the request by default.
3. **Redirects:** `fetchPublic` checks the initial URL and up to five redirect targets. It skips host and DNS checks for origins the caller marks as trusted. For other origins it rejects unresolved names. Across origins it keeps only `accept`, `accept-language`, `content-type` and `user-agent` headers.

Where SSRF checks apply:

- **Web fetch:** `POST /v1/web/fetch` runs `assertPublicUrlResolved` on the target before handing it to the fetch provider. The provider retrieves the page.
- **Web search:** direct search calls through `fetchPublic` trust the configured base origin unless `trustBaseUrl` is false. URL overrides must pass the literal check. Search through chat (`searchViaChat`) does not use this guard.
- **MCP tool discovery:** `/api/cli-tools/cowork-mcp-tools` runs under the three-layer guard for callers that are not on the same machine: it refuses a URL or a redirect whose host is private, resolves to a private address or doesn't resolve. Callers on the same machine can use private MCP servers.
- **Hugging Face image input:** image URLs passed on to a fal model get the literal check. Regent doesn't download them.
- **Remote images during translation:** image URL fetching resolves DNS once, rejects any host whose records hit the shared IP blocklist, pins the connection to the resolved public IP, does not follow redirects, enforces a byte cap, and checks image magic bytes.
- **Provider validation:** remote calls to `POST /api/provider-nodes/validate` run under the three-layer guard. A signed-in dashboard session may also test LAN and Tailscale hosts (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`, `100.64.0.0/10` excluding `100.100.100.0/24`, and Tailscale's `fd7a:115c:a1e0::/48`); loopback, link-local, and cloud metadata addresses remain blocked. Local-machine requests may validate self-hosted endpoints such as local Ollama.
- **Email alerts:** SMTP hosts are resolved once, checked against the SSRF guard (set `NOTIFY_SMTP_ALLOW_PRIVATE=true` to allow a local mail relay), and contacted by resolved IP. For hostnames, `starttls` (default) and `tls` use the SMTP hostname for certificate verification. `none` disables TLS. Resend requests never follow redirects.
- **Redeploy webhook:** requires `https` (plain `http` is accepted only for local/private network addresses), rejects `user:password` in the URL, and never follows redirects.
- **Not SSRF-guarded:** operator-configured provider base URLs (for example custom OpenAI- or Anthropic-compatible endpoints stored on a connection) are called directly during upstream request execution so self-hosted and LAN upstreams work.

## Access control and key isolation

### Dashboard and host boundaries

- **Protected by default:** both "Require login" (`requireLogin`) and "Require API key" (`requireApiKey`) default to `true`. Sign in to open `/dashboard`. Management APIs accept a dashboard session cookie (JWT) or the local CLI token. Public routes such as `/api/auth/login` skip session checks, as do the customer endpoints described below.
- **Model APIs:** `/v1`, `/v1beta`, `/api/v1`, `/api/v1beta`, `/codex` and `/responses` and their subpaths bypass the dashboard session and HTTP `421` checks. The gateway requires a valid API key or CLI token for remote access. Local requests with an allowed host can pass this gate without a key. Individual handlers can still require one.
- **Login off is local-only:** turning off "Require login" only waives sign-in for a browser on the same machine (loopback TCP peer, loopback `Host` and `Origin`, and no proxy forwarding headers). LAN, Docker-by-host-IP, reverse-proxy, and tunnel callers still require a dashboard session. Do not disable login behind a same-machine reverse proxy that strips or omits forwarding headers.
- **Host allow-list (DNS rebinding):** For pages, `/systemone` and `/api/*` outside the model APIs, the guard accepts `Host` values for `localhost`, `127.0.0.1`, `[::1]`, IP literals, `BASE_URL` / `NEXT_PUBLIC_BASE_URL`, active tunnel/Tailscale hosts, and names listed in `ALLOWED_HOSTS`. Other `Host` values receive HTTP `421`.
- **Local-only and always-protected routes:** routes that touch host files, spawn processes, or manage tunnels (`/api/cli-tools/*`, `/api/mcp/*`, `/api/tunnel/enable`, `/api/tunnel/disable`, `/api/tunnel/tailscale-install`, `/api/tunnel/tailscale-enable`, `/api/tunnel/tailscale-disable`, `/api/tunnel/tailscale-check`, `/api/headroom/start`, `/api/headroom/stop`, `/api/headroom/proxy`, `/api/headroom/extras`, `/api/headroom/restart`, `/api/auth/reset-password`, `/api/oauth/*/auto-import`, and the `lease-status` and `lease-connect` actions under `/api/oauth/minimax-code/` and `/api/oauth/minimax-code-global/`) are restricted to local requests or the local CLI token. Database export/import (`/api/settings/database`), backups (`/api/settings/backup`), shutdown (`/api/shutdown`, `/api/version/shutdown`), and desktop credential auto-import/lease routes always require a valid JWT or CLI token even when `requireLogin` is off.
- **Tunnel exposure gate:** Turning on the Cloudflare or Tailscale tunnel is refused while login is off, no password is stored in settings or the API key requirement is off. It checks for a stored password, not whether it differs from the default.
  - **After Regent restarts or the tunnel drops:** Regent applies the same rule before it brings an enabled tunnel back. While the rule refuses, the tunnel stays off and the log gives the reason after `[Tunnel] stays off:` or `[Tailscale] stays off:`. The tunnel comes back by itself once the settings pass.
  - **While a tunnel is running:** Regent checks an enabled tunnel that is already running at startup, such as a Tailscale funnel that outlived the last run. It also checks a tunnel within a minute after you turn it on, unless that tunnel has already passed a check since Regent started. If the rule refuses, Regent takes the tunnel down. Once a check has passed, turning a setting off leaves the tunnel running until it drops or Regent restarts. To close a tunnel at once, turn off the tunnel itself.
- **Large request bodies:** when a request states a body over 1 MiB (1,048,576 bytes), or sends more than that without stating a length, `custom-server.js` checks access before the rest of the body arrives and closes the connection if it refuses. Smaller bodies can arrive in full before the access check answers. A large request that arrives while the server is starting, before this early check is installed, gets neither the early check nor the `413` below: its body is taken in before the normal access check, and Regent logs a warning for the first such request. The development server (`bun run dev`) doesn't run `custom-server.js`, so it has no early check and no `413` either.
  - **Protected paths:** a caller without the access the path needs gets the same answer as for a small request, such as HTTP `401` or a redirect to `/login`.
  - **Paths open to everyone:** the sign-in routes, the customer endpoints, `/systemone`, pages outside `/dashboard` and the other public routes answer HTTP `413` with `{"error":"Request body too large without an API key or sign-in"}`.
  - **Exempt from the `413`:** callers with a valid API key, the local CLI token or a dashboard session, and browsers on the same machine while "Require login" is off. On `/systemone`, local requests with an allowed host are exempt too.
  - **What it doesn't limit:** a caller who passes the access check, for example with a valid API key, can still send large bodies.
- **Client IP trust rules:** `custom-server.js` derives the client IP from the TCP socket and strips client-supplied `X-Forwarded-For`. Forwarding headers are trusted only from a loopback proxy or IP/CIDR entries in `TRUSTED_PROXIES`.

### API key isolation

- **Model and combo allow-lists:** a restricted API key can call only the combos and models in its allow-list. Matching runs on resolved combo names and canonical `provider/model` identities before any provider credential lookup, so aliases or alternate spellings cannot bypass the list. `/v1/models` returns only what the key is allowed to call, and OpenRouter routing-override fields (`models`, `route`, `plugins`) are stripped from restricted keys' chat and `/systemone` requests.
- **Hard-stop budgets:** keys (and global spend) configured with a hard stop receive HTTP `429` before any upstream call once their period limit is reached.
- **Customer view (`/customer`, `GET /api/customer/usage`):** disabled by default and configurable to exclude individual keys. Authenticates only via `Authorization: Bearer <key>` (never query parameters) using constant-time comparison across all keys, with per-IP failed-attempt rate limiting. Every query filters `usageHistory` by that matched key's `id:<keyId>` reference (raw API keys are not stored in usage rows), so one key can never read another key's rows. The response includes the key name, period boundaries, spend, token and request totals, budget state, daily and per-model breakdowns, and recent requests with timestamps, requested models, status, tokens and spend. It omits routing traces and message bodies.
- **Customer rotation:** `POST /api/customer/rotate` requires the caller's key and works only for keys that can open the customer view. Each server process tracks up to five rotations per key in a rolling hour; restarting clears the counters. The [origin check](#origin-check) also applies.
- **Dashboard secrets:** treat dashboard responses as sensitive. `GET /api/keys` returns full client keys.
- **Pinned plugins:** Optional `pxpipe-proxy` installs are verified against a pinned version, tarball integrity hash, and extracted file-tree SHA-256 before loading.

### Origin check

For customer rotation and Playground `POST` requests, send an HTTP or HTTPS `Origin` whose parsed host (including any non-default port) matches `Host` case-insensitively. The check does not compare the scheme to the request scheme. Without `Origin`, it requires `Sec-Fetch-Site: same-origin`.

## Outbound connections

- **No telemetry or analytics:** Regent collects and sends no usage metrics, crash reports, or install identifiers to its authors or any analytics service. Per-connection machine IDs and client fingerprint headers (such as the Kiro machine ID sent to AWS) are sent only to the upstream providers you configure.
- **No hosted service:** Regent runs as a single self-hosted instance. Your database, credentials, and usage history stay in the [data folder](ARCHITECTURE.md#persistence).

Outbound network calls Regent makes by default:

- Requests and OAuth token refreshes to the upstream AI providers you configure.
- A release check (polled every 6 hours; a result is cached 24 hours, a failure 1 hour) against `https://api.github.com/repos/dev-marzahn/regent/releases?per_page=30` (with `Accept: application/vnd.github+json` and `User-Agent: regent/<version>`) to show update notices. Disable with `REGENT_UPDATE_CHECK=false`.
- A model capability catalog sync every 24 hours from `https://models.dev/api.json`. Disable with `MODEL_CATALOG_SYNC=off`.
- When a client lists models and at least one provider connection is active, a lookup (a successful result is cached 5 minutes) of the free OpenCode models at `https://opencode.ai/zen/v1/models`, even if none of the connections is OpenCode.
- When sending requests with Claude CLI headers, a lookup (a result is cached 6 hours, a failure 10 minutes) to `https://registry.npmjs.org/@anthropic-ai/claude-code/latest` for the current CLI version. Disable by pinning `CLAUDE_CLI_VERSION=<x.y.z>`.
- When a request goes to certain Google, GitHub Copilot, AWS or Cursor hosts without a proxy, or after a proxy fails and Regent goes direct, a DNS lookup of the host at Google's public DNS servers (`8.8.8.8`, `8.8.4.4`).
- When a chat request has an image, audio or video that its model isn't known to support, the request itself to a fallback model, by default a free OpenCode one at `https://opencode.ai`. A fallback model you choose can get requests with PDFs too. [Encrypted endpoints](#what-the-encryption-doesnt-hide) are an exception.
- When you open a provider's page in the dashboard, a request for its public model list, if the provider has one. This happens before you connect the provider too.

Additional outbound calls happen only when you configure or trigger the feature: a redeploy webhook ([`docs/UPDATES.md`](UPDATES.md)), SMTP or Resend budget alert emails, OIDC sign-in, Cloudflare or Tailscale tunnels (with installer downloads and, while one is enabled, even if the [tunnel exposure gate](#dashboard-and-host-boundaries) keeps it off, a TCP connection to `1.1.1.1:443` every 5 seconds to check that the internet is reachable), the pinned `pxpipe-proxy` install from `https://registry.npmjs.org/`, proxy-pool tests and deploys, and MCP registry lookups.

## Provider terms and sharing

Many AI providers prohibit sharing or reselling personal or consumer subscription accounts (OAuth-connected plans) in their terms of service.

Regent's key sharing, price plans, budgets, and `/customer` view are built for **API-key access** and for sharing within **your own team** where your provider agreements permit it — never for reselling consumer subscriptions. You are responsible for ensuring the accounts you connect and the keys you issue comply with each upstream provider's terms.

## Hardening checklist

Before exposing Regent beyond `localhost`:

1. Check the [authentication settings](ARCHITECTURE.md#environment) and use a strong dashboard password.
2. Keep **Require login** and **Require API key** turned on.
3. Follow the [key backup instructions](#encryption-at-rest).
4. Set `ALLOWED_HOSTS` for your reverse-proxy or LAN hostname, and `TRUSTED_PROXIES` for any non-loopback proxy in front of Regent.
