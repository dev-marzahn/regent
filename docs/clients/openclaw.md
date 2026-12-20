# Open Claw

Point Open Claw at Elizabeth's Proxy (`regent`) over the OpenAI Chat Completions API (`/v1/chat/completions`). Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Open Claw → Connect** (or **Update**) merges the following fields into `~/.openclaw/openclaw.json` (also available via **Manual config**):

```json
{
  "agents": {
    "defaults": {
      "model": {
        "primary": "regent/cc/claude-sonnet-5-5"
      }
    }
  },
  "models": {
    "providers": {
      "regent": {
        "baseUrl": "http://localhost:20128/v1",
        "apiKey": "YOUR_REGENT_API_KEY",
        "api": "openai-completions",
        "models": [
          {
            "id": "cc/claude-sonnet-5-5",
            "name": "claude-sonnet-5-5"
          }
        ]
      }
    }
  }
}
```

**Connect** also adds each selected model to `agents.defaults.models` (as `"regent/<model>": {}`), and for every agent in `agents.list` with an `agentDir`, writes `<agentDir>/models.json` with `providers.regent`.

**Disconnect** removes `models.providers.regent`, all `regent/*` entries from `agents.defaults.models`, and `agents.defaults.model.primary` when it points at `regent/*`.

## Known limits

- **Disconnect** leaves per-agent `agents.list[i].model` overrides in `openclaw.json` and the files at `<agentDir>/models.json`. Check both for `regent` entries before switching providers.
