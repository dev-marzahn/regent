# Pi (pi-coding-agent)

Point Pi (`pi-coding-agent`) at Elizabeth's Proxy (`regent`) as an OpenAI-compatible provider. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Pi → Connect** (or **Update**) merges `providers.regent` into `~/.pi/agent/models.json` (or `~/.pi/models.json` if that legacy path already exists and `~/.pi/agent/models.json` does not):

```json
{
  "providers": {
    "regent": {
      "baseUrl": "http://localhost:20128/v1",
      "apiKey": "YOUR_REGENT_API_KEY",
      "api": "openai-completions",
      "models": [
        {
          "id": "cc/claude-sonnet-5-5",
          "name": "cc/claude-sonnet-5-5",
          "contextWindow": 200000,
          "maxTokens": 64000
        }
      ]
    }
  }
}
```

In the dashboard you can set `contextWindow` and `maxTokens`. Use the settings API or edit `models.json` for `input`, `reasoning` and `thinkingLevelMap`. Select the model in Pi with `/model`.

**Disconnect** removes `providers.regent` (and any legacy `providers.9router`) from `models.json`.

## Known limits

- **Connect** defaults each model's `contextWindow` to `200000` and `maxTokens` to `64000`. A value you set is kept up to `2000000` and `200000` respectively; a larger one falls back to the default.
- If `providers.regent.apiKey` is already set in `models.json` and no new key is passed, **Connect** / **Update** keeps the existing key.
