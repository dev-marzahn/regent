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

**Disconnect** removes `base_url`, `api_key` and `model` from `[providers.openai]` and the top-level `provider = "openai"`, [where they are Regent's](README.md#what-disconnect-removes). Your other keys stay. If `base_url` is your own, `provider` stays too, so your endpoint remains selected.

## Known limits

- **Connect** and **Disconnect** rewrite `~/.deepseek/config.toml` without your comments. If the file isn't valid TOML, both fail with HTTP `409` and leave it as it was; fix or remove it first.
