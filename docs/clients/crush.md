# Crush

Point Charm's Crush terminal coding agent at Elizabeth's Proxy (`regent`) as an `openai-compat` provider. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Crush → Connect** (or **Update**) merges `providers.regent` into `~/.config/crush/crush.json` (respecting `XDG_CONFIG_HOME` when set):

```json
{
  "providers": {
    "regent": {
      "type": "openai-compat",
      "base_url": "http://localhost:20128/v1",
      "api_key": "YOUR_REGENT_API_KEY",
      "models": [
        {
          "id": "cc/claude-sonnet-5-5",
          "name": "cc/claude-sonnet-5-5",
          "context_window": 128000
        }
      ]
    }
  }
}
```

**Disconnect** removes `providers.regent` (and any legacy `providers.9router`) from `crush.json`.

## Known limits

- **Connect** writes a single model entry with a fixed `context_window` of `128000`; edit `~/.config/crush/crush.json` directly to add multiple models or adjust `context_window`.
