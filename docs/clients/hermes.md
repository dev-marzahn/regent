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

In a block that already exists, **Connect** sets the fields shown above and keeps your other settings, comments and indentation. Outside `stt`, it removes `api_mode`, a `model` inside the `model` block and a `default` inside a delegation or auxiliary block. A comment at the end of a line it sets or removes goes too.

**Disconnect** works on the selected profile. It removes the fields shown above from `config.yaml` and `OPENAI_API_KEY` from `.env`, [where they are Regent's](README.md#what-disconnect-removes). Your own `custom` blocks stay. Inside a block **Connect** filled, your other settings stay, and so do comments on lines of their own. A comment at the end of a removed line goes too. A block you pointed at another server after **Connect** stays whole. If it still reads `${OPENAI_API_KEY}`, put that server's key in `.env`: Regent's key goes.

## Known limits

- **Connect** can't fill settings written inline (`vision: { provider: auto }`) or as a YAML alias. It names the setting and changes nothing. Write its settings on lines of their own, then try again. When you update all profiles at once, a profile whose `model` is inline or an alias fails without stopping the others. Delegation and auxiliary blocks written that way stay as they are, and the result doesn't mention them.
- In a setup Regent [has no record of](README.md#what-disconnect-removes), **Disconnect** can't tell whose a block is if it reads `${OPENAI_API_KEY}` and its address isn't one Regent recognises, such as a custom domain. It then goes by the main `model` block. If that block has `provider: "custom"` and reads `${OPENAI_API_KEY}`, and `.env` holds a Regent key, **Disconnect** removes Regent's fields from it and from every such block with the same address. All other such blocks stay, for example speech-to-text when the main model is on another provider. Delete the ones that are Regent's by hand.
- The picker includes `default` even if its directory is missing. **Connect** can create that directory. Named profiles must already exist and hold a Hermes identity file (`config.yaml`, `.env`, `SOUL.md`, `profile.yaml`, `auth.json`, or `state.db`).
- Updating all profiles at once covers profiles whose main model uses `provider: "custom"` or that have no main model yet, and skips profiles on another provider. If the main model uses `provider: "custom"`, every `custom` delegation or auxiliary block that names a model then points at Regent, also one you had set to your own server. Blocks written inline or as an alias are the exception. Speech-to-text stays as it is.
