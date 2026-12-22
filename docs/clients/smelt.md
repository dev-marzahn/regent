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

**Disconnect** removes `baseUrl`, `apiKey` and `model` from `~/.smelt/config.json`, [where they are Regent's](README.md#what-disconnect-removes), and always `_managedBy`. Your other keys stay. It deletes the file if no keys remain.

## Known limits

- If `~/.smelt/config.json` isn't valid JSON, see [Files Regent can't read](README.md#files-regent-cant-read).
- Smelt stores a single active `model` in `~/.smelt/config.json`; click **Update** or edit the file to switch models.
