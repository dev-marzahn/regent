# Grok Build

Point xAI's Grok Build CLI at Elizabeth's Proxy (`regent`) via custom TOML model slots. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Grok Build → Connect** (or **Update**) merges `[models]` and `[model.regent]` into `~/.grok/config.toml` (Windows: `%USERPROFILE%\.grok\config.toml`; also available via **Manual config**), and keeps your previous default in a `# regent-prev-default` comment so **Disconnect** can restore it:

```toml
[models]
default = "regent"

[model.regent]
model = "cc/claude-sonnet-5-5"
base_url = "http://localhost:20128/v1"
name = "Elizabeth's Proxy"
description = "Routed via Elizabeth's Proxy gateway"
api_backend = "chat_completions"
api_key = "YOUR_REGENT_API_KEY"
context_window = 200000
```

When subagent overrides (`general-purpose`, `explore`, or `plan`) are configured in the dashboard, **Connect** also adds `[subagents.models]` entries (`<type> = "regent-<type>"`) and matching `[model.regent-<type>]` sections. **Manual config** uses `context_window = 200000` as shown above. **Connect** uses the model's capabilities unless the request supplies a valid context window.

Run `grok` (or switch inside a session with `/model regent`, and back with `/model grok-build`).

**Disconnect** removes `[model.regent]` and the three `[model.regent-<type>]` sections, with everything in them. Where the default or a subagent model still points at one of them, the model you had before comes back, or the line goes if you had none. A model you set yourself after connecting stays, and so does the rest of the file. If nothing else is left, **Disconnect** deletes the file.

## Known limits

- `api_backend` is set to `"chat_completions"` (`/v1/chat/completions`).
