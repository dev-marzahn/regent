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

When multiple models are selected, **Connect** writes one entry per model with IDs `custom:regent-0`, `custom:regent-1`, and so on in selection order. The first model you select is the default and comes first in the list. Your own custom models follow Regent's.

**Disconnect** removes only `custom:regent-*` (and legacy `custom:9Router*`) entries from `customModels`, with any changes you made in them. Your own custom models stay in their order, and each `index` that **Connect** shifted moves back.

## Known limits

- **Connect** writes a fixed `maxOutputTokens` of `131072` and `noImageSupport: false` for every entry; edit `~/.factory/settings.json` directly if a specific model needs different limits.
- Each **Connect** / **Update** replaces all existing `custom:regent-*` entries with the currently selected list.
