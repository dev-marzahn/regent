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

If you already have an `explorer` agent, **Connect** changes only its `model`: your prompt and permissions stay.

**Disconnect** removes `provider.regent`, with everything in it. Where `model` or the explorer's `model` starts with `regent/`, the model that **Connect** replaced comes back, or the setting goes if there was none. An `explorer` agent that **Connect** added goes too, but if you changed it, only its `model` goes. A model of another provider that you set after connecting stays, and so do your other settings. If nothing else is left, the file stays with an empty `{}`.

## Known limits

- **Disconnect** leaves `regent/` models that you set anywhere else, such as in another agent. Delete them by hand.
- If `opencode.json` has comments or trailing commas, **Connect** in the dashboard replaces the whole file and your settings are only in its [backup](README.md#backups). Make it plain JSON first.
- If you add comments or trailing commas to `opencode.json` while connected, the dashboard can't disconnect it and the API key stays in the file. With comments, it doesn't show the connection either. Make the file plain JSON, then use **Disconnect**.
- Every model you want to switch to in OpenCode must be listed under `provider.regent.models`.
- When you pass a model name in `config.model` or `agent.explorer.model`, OpenCode requires the `regent/` provider prefix (`regent/<provider>/<model>`).
