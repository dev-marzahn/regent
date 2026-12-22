# OpenAI Codex CLI / App

Point OpenAI Codex CLI (and Codex App) at Elizabeth's Proxy (`regent`) over the OpenAI Responses API (`/v1/responses`). Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → OpenAI Codex CLI / App → Connect** (or **Update**) merges the following fields into `~/.codex/config.toml` (also available via **Manual config**) and migrates any `~/.codex/<name>.config.toml` profile files that still reference the legacy `9router` provider key:

```toml
model = "cx/gpt-6.2-astra"
model_provider = "regent"

[model_providers.regent]
name = "Elizabeth's Proxy"
base_url = "http://localhost:20128/v1"
wire_api = "responses"

[model_providers.regent.http_headers]
Authorization = "Bearer YOUR_REGENT_API_KEY"

[agents]
default_subagent_model = "cx/gpt-6.2-astra"
```

When a separate subagent model is chosen in the dashboard, `agents.default_subagent_model` is set to that model instead of repeating `model`.

**Profiles → Add profile** writes `~/.codex/<name>.config.toml` with its own `model` and `model_provider = "regent"`, for `codex -p <name>`. The delete button next to a profile removes its file.

**Disconnect** removes these from `~/.codex/config.toml`:

- the `regent` and `9router` provider tables, and `model_provider` if it names one of them
- `model` and `agents.default_subagent_model`, [where they are Regent's](README.md#what-disconnect-removes)

It also removes `OPENAI_API_KEY` and `auth_mode = "apikey"` from `~/.codex/auth.json` if the key is a Regent key. Your own OpenAI login stays. So do the files that **Add profile** wrote, which still name the removed `regent` provider: delete each with the button next to its profile.

## Known limits

- Custom providers in Codex ignore `~/.codex/auth.json`, so the API key is stored in plaintext inside `~/.codex/config.toml` under `[model_providers.regent.http_headers]`.
- In a setup Regent has no record of, **Disconnect** also removes an `[agents.subagent]` table that holds only `model`, even if you added it.
- `wire_api` is fixed to `"responses"`; upstream models must work through Regent's Responses API route (`/v1/responses`).
