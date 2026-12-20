# Qwen Code

Point Alibaba's Qwen Code CLI (`qwen`) at Elizabeth's Proxy (`regent`) as an OpenAI-compatible provider. Base URL, API key and model names: [Client Tools](README.md). Any model Regent serves works, not only Qwen models.

## Configuration

Qwen Code uses guided setup in **CLI Tools** (there is no automatic **Connect** button). Save the following JSON to `~/.qwen/settings.json` (Windows: `%USERPROFILE%\.qwen\settings.json`):

```json
{
  "security": {
    "auth": {
      "selectedType": "openai",
      "apiKey": "YOUR_REGENT_API_KEY",
      "baseUrl": "http://localhost:20128/v1"
    }
  },
  "model": {
    "name": "cc/claude-sonnet-5-5"
  }
}
```

## Known limits

- No one-click **Connect** or **Disconnect** in the dashboard; edit `~/.qwen/settings.json` manually.
