# DeepSeek TUI

Point DeepSeek TUI at Elizabeth's Proxy (`regent`) via its `openai` provider mode. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → DeepSeek TUI → Connect** (or **Update**) merges the following section into `~/.deepseek/config.toml` (Windows: `%USERPROFILE%\.deepseek\config.toml`; also available via **Manual config**) and sets top-level `provider = "openai"`:

```toml
[providers.openai]
base_url = "http://localhost:20128/v1"
api_key = "YOUR_REGENT_API_KEY"
model = "deepseek/deepseek-chat"
```

When configuring manually, also set `provider = "openai"` at the top level of `~/.deepseek/config.toml`.

**Disconnect** removes `provider = "openai"` and the `base_url`, `api_key`, and `model` keys under `[providers.openai]`.

## Known limits

- If `~/.deepseek/config.toml` already exists and contains invalid TOML, **Connect** fails with HTTP `409` rather than overwriting the file; fix or remove the broken TOML first.
