# Factory Droid

Point Factory Droid at Elizabeth's Proxy (`regent`) via custom OpenAI-compatible model entries. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Factory Droid → Connect** (or **Update**) merges entries into `customModels` in `~/.factory/settings.json` (example with no other custom models):

```json
{
  "customModels": [
    {
      "model": "cc/claude-sonnet-5-5",
      "id": "custom:regent-0",
      "index": 0,
      "baseUrl": "http://localhost:20128/v1",
      "apiKey": "YOUR_REGENT_API_KEY",
      "displayName": "cc/claude-sonnet-5-5",
      "maxOutputTokens": 131072,
      "noImageSupport": false,
      "provider": "openai"
    }
  ]
}
```

When multiple models are selected, **Connect** writes one entry per model with IDs `custom:regent-0`, `custom:regent-1`, and so on in selection order. Check the first entry afterward: Regent uses the active model's position in your selection to reorder the combined list. If you have other custom models, one of those can come first instead.

**Disconnect** removes only `custom:regent-*` (and legacy `custom:9Router*`) entries from `customModels`, keeping any other custom models intact.

## Known limits

- **Connect** writes a fixed `maxOutputTokens` of `131072` and `noImageSupport: false` for every entry; edit `~/.factory/settings.json` directly if a specific model needs different limits.
- Each **Connect** / **Update** replaces all existing `custom:regent-*` entries with the currently selected list.
