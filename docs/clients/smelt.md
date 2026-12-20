# Smelt

Point Smelt at Elizabeth's Proxy (`regent`) as an OpenAI-compatible endpoint. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Smelt → Connect** (or **Update**) merges the following fields into `~/.smelt/config.json`:

```json
{
  "baseUrl": "http://localhost:20128/v1",
  "apiKey": "YOUR_REGENT_API_KEY",
  "model": "cc/claude-sonnet-5-5",
  "_managedBy": "regent"
}
```

**Disconnect** removes `baseUrl`, `apiKey`, `model`, and `_managedBy` from `~/.smelt/config.json` (and deletes the file if no other keys remain).

## Known limits

- Smelt stores a single active `model` in `~/.smelt/config.json`; click **Update** or edit the file to switch models.
