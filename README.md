<div align="center">
  <img src="./public/icons/icon-192.svg" alt="" width="72" height="72"/>

  # Elizabeth's Proxy

  Share your AI subscriptions and keys safely: one OpenAI-compatible endpoint, a key per person with spend caps and usage, and fallback across providers and accounts.
</div>

<picture>
  <source media="(prefers-color-scheme: dark)" srcset="docs/images/readme/hero-dark.webp">
  <img alt="Providers overview: live providers, healthy accounts and failures at a glance" src="docs/images/readme/hero-light.webp">
</picture>

<a href="docs/images/launch/demo.mp4"><img alt="60-second demo: dashboard, one routed request, a key with a budget, and its usage (open for the video)" src="docs/images/launch/demo.gif" width="720"></a>

**Share access without handing out raw provider keys.** Run one self-hosted gateway and give each teammate or customer their own Regent API key, with spend caps, price plans, model allow-lists, and an isolated usage view, while your upstream credentials stay encrypted on your machine. Point your own tools (Claude Code, Codex, Cursor, Cline, OpenCode, or any OpenAI-compatible client) at it ([client setup](docs/clients/README.md)) and Elizabeth's Proxy translates formats and falls back across accounts when one hits a rate limit.

- **Small teams and resellers:** hand each teammate or customer their own key with budgets, markup plans, and a record of what it spent. Customer keys are for API-key access; subscription accounts are for sharing within your own team where provider terms permit ([`docs/SECURITY.md`](docs/SECURITY.md)).
- **Solo power users:** one endpoint for all your AI tools, falling back to another account or provider when one hits a rate limit or an expired token.

Before you allow remote access, read the [hardening checklist](docs/SECURITY.md#hardening-checklist).

## Quick start (5 minutes)

### 1. Start Regent with Docker

Choose a unique password and check that the [image tag](docs/UPDATES.md#docker-image-tags) you want is available in [GHCR](https://github.com/dev-marzahn/regent/pkgs/container/regent). The example uses the stable `102` series.

```bash
docker run -d --name regent -p 127.0.0.1:20128:20128 \
  -e INITIAL_PASSWORD='pick-a-real-password' \
  -e JWT_SECRET="$(openssl rand -hex 32)" \
  -v regent-data:/app/data \
  ghcr.io/dev-marzahn/regent:102
```

This binds to localhost only (change `127.0.0.1:20128:20128` to `20128:20128` if you intentionally want LAN access, or use a tunnel from **Endpoint & Key**). Wait a few seconds for startup (`curl http://localhost:20128/api/health` returns `200`).

> [!IMPORTANT]
> Follow the [key management and backup instructions](docs/SECURITY.md#encryption-at-rest). If you supply your own `CREDENTIALS_KEY`, generate it once before first start (`openssl rand -base64 32`), save it in a secret manager and export the same value each time you create the container. Add `-e "CREDENTIALS_KEY=${CREDENTIALS_KEY:?Export the saved key}"` to `docker run`.

### 2. Sign in to the dashboard

Open <http://localhost:20128/dashboard>, enter the `INITIAL_PASSWORD` you set above, and click **Login**. You land on **Endpoint & Key**.

### 3. Add one provider

1. Open **Providers** in the sidebar.
2. **Built-in provider:** click **Connect another provider** (or switch the list toggle to **All**), select a provider such as **OpenAI** or **Anthropic**, click **Add API key** (or **Sign in to connect** for an OAuth account), paste your credential, and save.
3. **Custom or local upstream:** with the list toggle on **In use**, click **Add OpenAI-compatible endpoint** (or **Add Anthropic-compatible endpoint**), enter a **Name**, **Model prefix**, **Base URL** (for example `http://host.docker.internal:11434/v1`), and **API key**, then click **Create endpoint**.

   If the server sleeps when idle and answers 503 while it starts, as a [Modal Server](https://modal.com/docs/guide/servers) with no running container does, set **Startup wait** to more time than it needs to start. Regent then retries a chat request until the server is up or the time is over. The default is **Off**, which leaves only the [usual retries](docs/ARCHITECTURE.md#retries-and-the-startup-wait). To change it later, click **Edit** on the endpoint's page.

   The client gets nothing until the server is up. The client and any proxy in front of Regent must allow a silent connection that long: check [their default limits](docs/ARCHITECTURE.md#how-long-clients-and-proxies-wait).

   If the model runs on a rented server, Regent can encrypt the requests to it, so its host can't read them on the way. Run the [decryption server](sealed-server/README.md) next to the model and enter its key as **Public key**. Read [what the encryption doesn't hide](docs/SECURITY.md#what-the-encryption-doesnt-hide) first.

### 4. Create an API key

1. Open **Endpoint & Key** in the sidebar.
2. In the **Keys** section, click **New key**.
3. Enter a name (for example `My laptop`), click **Create key**, and copy the key using its copy button.

### 5. Send your first request

Replace `<your-regent-key>` with your key and `openai/gpt-4o-mini` with a model of the provider you added ([model names](docs/clients/README.md)):

```bash
curl http://localhost:20128/v1/chat/completions \
  -H "Authorization: Bearer <your-regent-key>" \
  -H "Content-Type: application/json" \
  -d '{
    "model": "openai/gpt-4o-mini",
    "messages": [{"role": "user", "content": "Say hello in one sentence."}]
  }'
```

The provider answers through Regent, and the request appears under **Usage** in the dashboard.

### Other ways to run

- **Docker Compose**, volumes and image tags: [`DOCKER.md`](DOCKER.md). Which tag to pin and how to upgrade: [`docs/UPDATES.md`](docs/UPDATES.md).
- **From source:** needs [Bun](https://bun.sh) 1.3+ to install, JDK 21 to build (17 or newer works; [Temurin](https://adoptium.net/temurin/releases/?version=21) is one) and Node (version in `.node-version`) to build and run. The JDK compiles the [Kotlin library](kotlin/README.md). Copy [`.env.example`](.env.example) to `.env` before building. Set `INITIAL_PASSWORD` and `JWT_SECRET` to separate, long random values. Change `DATA_DIR` to a folder Regent can write to, or remove that line to use the [default data folder](docs/ARCHITECTURE.md#persistence).

```bash
bun install
bun run build
bun run start --port 20128    # dashboard: http://localhost:20128/dashboard
```

Contributor commands (dev server, tests): [`CLAUDE.md`](CLAUDE.md).

### Configuration

See [environment variables](docs/ARCHITECTURE.md#environment), [data storage](docs/ARCHITECTURE.md#persistence) and the [`regent` CLI launcher](cli/README.md).

## Connect your tools

For Docker, remote servers and tools that show setup instructions, follow the [client guide](docs/clients/README.md) on the machine where you use the tool. If Regent runs on that machine and can write the tool's settings, open **CLI Tools**, select the tool and click **Connect**.

<img alt="CLI Tools: Claude Code connect panel" src="docs/images/readme/cli-tools.webp" width="720">

## What it does

### Keys, pricing and budgets

- **Per-person API keys and allow-lists.** Issue a separate key per teammate, customer, or tool, pause or revoke it anytime, and optionally restrict it to specific models or combos.
- **Price plans per key.** Charge each key by a plan: a markup over upstream cost, an optional minimum per request, and custom per-model rates. Usage records both what you pay (cost) and what the key is charged.
- **Anthropic's web searches.** Cost includes $0.01 for each web search the reply reports, on top of the tokens. This covers Claude models through Claude Code accounts, Anthropic API keys and Anthropic-compatible endpoints. The token prices you set don't change it. A key with a custom rate for the model isn't charged for searches, but your cost still includes them.
- **Transcriptions.** Cost is the price OpenRouter reports, or the tokens OpenAI's `gpt-4o-transcribe` models and Gemini report at their token prices. Other transcriptions are recorded with a cost of $0, so spend limits don't count them: OpenAI's `whisper-1`, Gemini Live, OpenAI Codex, Groq, Deepgram, AssemblyAI, ElevenLabs, xAI, Hugging Face and self-hosted servers. Request limits count every transcription.
- **Budgets and hard stops.** Per key (on what it's charged) and global (on what you pay), per day or month: spend, token and request limits, warnings at chosen percentages, and an optional hard stop that refuses requests once a limit is reached. Alerts go out by email over SMTP or Resend, to you and optionally to the key's holder.

  <img alt="API key card with its price plan and budget bar" src="docs/images/readme/key-billing.webp" width="320">

- **Isolated customer view.** At `/customer`, a key holder enters their key to see their own spend, budget, daily chart and recent requests. It shows the model name they asked for, never the provider, account, your cost, or another key's data. Off unless you turn it on in **Settings**, and can be blocked per key.

  <img alt="Customer view of one key's spend and budget" src="docs/images/readme/customer-view.webp" width="720">

### Routing and fallback

- **Multi-account fallback.** Connect several accounts so another can take over during a [cooldown](docs/ARCHITECTURE.md#fallback). See [conversation affinity](docs/ARCHITECTURE.md#combo-strategies) for how Regent chooses an account.
- **Combos.** Name a list of models, choose a [routing strategy](docs/ARCHITECTURE.md#combo-strategies) and send the combo name as the model.

  <img alt="Combo with four steps and its routing options" src="docs/images/readme/combos.webp" width="720">

- **Format translation.** Clients speak OpenAI Chat, OpenAI Responses, Anthropic Messages or Gemini; the proxy translates to whatever the upstream speaks (including Kiro, Cursor, Vertex, Ollama and others), streaming included.
- **OAuth and API keys.** Sign in with subscription accounts via OAuth or paste API keys; tokens refresh on their own. Free, no-auth providers work out of the box.
- **Media providers.** Speech, transcription, embeddings, image and video generation, image description, web search and fetch, each with its own providers and combos.
- **Request pipelines.** Steps that clean requests before they reach a provider: strip tags or sections, redact keys and tokens, custom regex. Attach one to an API key or combo, or pick it per request with the `X-Regent-Pipeline` header.

  <img alt="Request pipeline with its steps and a live preview" src="docs/images/readme/request-pipelines.webp" width="720">

- **Token saver.** Shortens long command output (`git status`, `ls -l`, `find`, build and install logs) before the model sees it. If shortening fails, the request still goes out.
- **TLS fingerprint impersonation (opt-in).** Per connection, upstream calls can present a Chrome, Edge, Firefox, Safari or OkHttp TLS/HTTP2 fingerprint (via the optional `wreq-js` package).

### Observability

- **Live traffic and usage.** Every request as it happens: model, provider, tokens in/out, cache hits, cost, latency, errors. Totals and trends by day, week or month.

  <img alt="Usage page with live traffic and totals" src="docs/images/readme/usage.webp" width="720">

- **Request inspector.** Click a request to see its route: which combo step and account were tried, why each one failed, and which one answered.

  <img alt="Request inspector showing two fallbacks before a successful attempt" src="docs/images/readme/request-inspector.webp" width="720">

- **Quota.** Remaining limits per subscription account (Claude Code, Codex, GitHub Copilot, Groq and others that report them): session and weekly windows, a timeline of upcoming resets, and capacity left across all accounts of a provider.

  <img alt="Quota page with per-account limits and a reset timeline" src="docs/images/readme/quota.webp" width="720">

- **Playground.** Chat with a connected model from the dashboard to try it out.

### Reaching it

- **Endpoint.** Manage client keys, turn on **Require API key** and check the [access requirements](docs/SECURITY.md#dashboard-and-host-boundaries) for Cloudflare or Tailscale tunnels.

  <img alt="Endpoint page with access checks and API keys" src="docs/images/readme/endpoint.webp" width="720">

## Docs

- [`docs/clients/`](docs/clients/README.md): per-tool setup guides (Claude Code, Codex, Cursor, Cline, OpenCode and more).
- [`docs/SHARING.md`](docs/SHARING.md): share your Regent with a teammate, step by step.
- [`docs/COMPARISON.md`](docs/COMPARISON.md): how it compares with 9Router, LiteLLM and OpenRouter.
- [`docs/SECURITY.md`](docs/SECURITY.md): encryption at rest, SSRF guard, key isolation, outbound traffic and provider terms.
- [`DOCKER.md`](DOCKER.md): Docker and Docker Compose setup, volumes, and image publishing.
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md): request lifecycle, fallback, OAuth and token refresh, data model.
- [`docs/DESIGN.md`](docs/DESIGN.md): the dashboard's design system.
- [`docs/UPDATES.md`](docs/UPDATES.md): upgrading, image tags, update notices, the redeploy webhook.
- [Releases page](https://github.com/dev-marzahn/regent/releases): what changed in each release.
- [`CLAUDE.md`](CLAUDE.md): commands, tests and conventions for contributors.

## Credits

Elizabeth's Proxy is a fork of [9Router](https://github.com/decolua/9router) by decolua and contributors and pulls in upstream updates. It builds on [CLIProxyAPI](https://github.com/router-for-me/CLIProxyAPI), [RTK](https://github.com/rtk-ai/rtk), [Caveman](https://github.com/JuliusBrussee/caveman) and [Ponytail](https://github.com/DietrichGebert/ponytail).

## License

MIT. See [LICENSE](LICENSE).
