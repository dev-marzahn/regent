# Cline

Point Cline at Elizabeth's Proxy (`regent`) using Cline's OpenAI-compatible provider mode. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Cline → Connect** (or **Update**) updates two files under `~/.cline/data/` (also available via **Manual config**).

`~/.cline/data/globalState.json`:

```json
{
  "actModeApiProvider": "openai",
  "planModeApiProvider": "openai",
  "openAiBaseUrl": "http://localhost:20128",
  "openAiModelId": "cc/claude-sonnet-5-5",
  "planModeOpenAiModelId": "cc/claude-sonnet-5-5"
}
```

`~/.cline/data/secrets.json`:

```json
{
  "openAiApiKey": "YOUR_REGENT_API_KEY"
}
```

**Disconnect** removes `openAiApiKey` from `secrets.json` and `openAiBaseUrl`, `openAiModelId` and `planModeOpenAiModelId` from `globalState.json`, [where they are Regent's](README.md#what-disconnect-removes). When it removes `openAiBaseUrl`, it also resets `actModeApiProvider` and `planModeApiProvider` where they are still `"openai"`: it removes them if Regent has a record that **Connect** added them, and otherwise sets them to `"cline"`. An endpoint you set after connecting stays selected.

## Known limits

- Cline expects `openAiBaseUrl` **without** `/v1`; including `/v1` causes double `/v1/v1` paths.
- **Connect** writes both Act mode (`openAiModelId`) and Plan mode (`planModeOpenAiModelId`) to the same model; edit `globalState.json` directly if you want different models for Plan and Act.
