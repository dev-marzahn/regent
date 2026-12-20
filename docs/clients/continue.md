# Continue

Point the Continue IDE extension at Elizabeth's Proxy (`regent`) as an OpenAI-compatible model entry. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

Open your Continue configuration file and add an entry to the `models` array:

```json
{
  "apiBase": "http://localhost:20128/v1",
  "title": "cc/claude-sonnet-5-5",
  "model": "cc/claude-sonnet-5-5",
  "provider": "openai",
  "apiKey": "YOUR_REGENT_API_KEY"
}
```

## Known limits

- No one-click **Connect** or **Disconnect** in the dashboard; edit your Continue config file directly.
- Each model you want in Continue's picker needs its own object in the `models` array.
