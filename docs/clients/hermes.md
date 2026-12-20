# Hermes Agent

Point Nous Research's Hermes Agent at Elizabeth's Proxy (`regent`) as a `custom` OpenAI-compatible provider, per profile. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

For the default profile (`~/.hermes`), **CLI Tools → Hermes Agent → Connect** (or **Update**) updates `~/.hermes/config.yaml` and `~/.hermes/.env` (also available via **Manual config**). Named profiles live under `~/.hermes/profiles/<name>/` (created with `hermes profile create`).

`~/.hermes/config.yaml`:

```yaml
model:
  default: "cc/claude-sonnet-5-5"
  provider: "custom"
  base_url: "http://localhost:20128/v1"
  api_key: ${OPENAI_API_KEY}
```

Optional blocks **Connect** can also write into `config.yaml`:

- **Delegation (subagents):**
  ```yaml
  delegation:
    provider: "custom"
    model: "cc/claude-haiku-4-5-20251001"
    base_url: "http://localhost:20128/v1"
    api_key: ${OPENAI_API_KEY}
  ```
- **Auxiliary roles** (such as `vision`, `compression`, `title_generation`, `review`):
  ```yaml
  auxiliary:
    vision:
      provider: "custom"
      model: "cc/claude-sonnet-5-5"
      base_url: "http://localhost:20128/v1"
      api_key: ${OPENAI_API_KEY}
  ```
- **Speech-to-text (`/v1/audio/transcriptions`):**
  ```yaml
  stt:
    enabled: true
    provider: "openai"
    openai:
      model: "groq/whisper-large-v3"
      base_url: "http://localhost:20128/v1"
      api_key: ${OPENAI_API_KEY}
  ```

`~/.hermes/.env` (only `OPENAI_API_KEY` is upserted; other variables stay untouched):

```dotenv
OPENAI_API_KEY=YOUR_REGENT_API_KEY
```

**Disconnect** removes only blocks with `provider: "custom"` (plus Regent's `stt.openai` keys); blocks owned by other providers survive.

## Known limits

- The picker includes `default` even if its directory is missing. **Connect** can create that directory. Named profiles must already exist and hold a Hermes identity file (`config.yaml`, `.env`, `SOUL.md`, `profile.yaml`, `auth.json`, or `state.db`).
- Updating all profiles at once only refreshes profiles already using `provider: "custom"` or with no main model yet; profiles on another provider are skipped.
