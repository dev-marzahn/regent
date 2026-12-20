# OpenCode

Point OpenCode at Elizabeth's Proxy (`regent`) as an OpenAI-compatible provider with multi-model support. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → OpenCode → Connect** (or **Update**) merges the following structure into `~/.config/opencode/opencode.json` (also available via **Manual config**):

```json
{
  "provider": {
    "regent": {
      "npm": "@ai-sdk/openai-compatible",
      "options": {
        "baseURL": "http://localhost:20128/v1",
        "apiKey": "YOUR_REGENT_API_KEY"
      },
      "models": {
        "cc/claude-sonnet-5-5": {
          "name": "cc/claude-sonnet-5-5",
          "modalities": {
            "input": ["text", "image"],
            "output": ["text"]
          }
        }
      }
    }
  },
  "model": "regent/cc/claude-sonnet-5-5",
  "agent": {
    "explorer": {
      "description": "Fast explorer subagent for codebase exploration",
      "mode": "subagent",
      "model": "regent/cc/claude-sonnet-5-5"
    }
  }
}
```

For models with reasoning levels in Regent, **Connect** also adds a `variants` map (each level mapped to `{ "reasoningEffort": "<level>" }`) unless you already customized `variants` for that model.

**Disconnect** removes `provider.regent`, clears `model` when it starts with `regent/`, and removes `agent.explorer` when it points at `regent/`.

## Known limits

- Every model you want to switch to in OpenCode must be listed under `provider.regent.models`.
- When you pass a model name in `config.model` or `agent.explorer.model`, OpenCode requires the `regent/` provider prefix (`regent/<provider>/<model>`).
