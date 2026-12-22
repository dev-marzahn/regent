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

**Connect** also adds each selected model to `agents.defaults.models` (as `"regent/<model>": {}`), and for every agent in `agents.list` with an `agentDir`, adds `providers.regent` to `<agentDir>/models.json`. A model you pick for one agent replaces that agent's primary model in `agents.list`. Fallbacks stay as they are.

**Disconnect** removes the `regent` provider, API key included, from `openclaw.json` and from the `models.json` of every agent in `agents.list`, and all `regent/*` entries from `agents.defaults.models`. Where the default or an agent's primary model points at `regent/*`, the model that **Connect** replaced comes back, or the setting goes if there was none. A model of another provider that you set after connecting stays, and so do your other settings. **Disconnect** deletes a file with nothing else left in it, but not an agent folder that **Connect** created.

If an agent's `models.json` can't be read or written, **Disconnect** names the file in an error and leaves `openclaw.json` connected. Fix the file, then use **Disconnect** again.

## Known limits

- If you delete an agent or change its `agentDir` while connected, its old `models.json` keeps the API key after **Disconnect**. Delete `providers.regent` from that file by hand, and any `models.json.regent.bak` next to it.
- After a **Disconnect** in version 102.11.0 or older, agent files can still hold the API key. Use **Connect**, then **Disconnect** to remove it.
- **Disconnect** leaves `regent/*` models that you added as fallbacks. Delete them by hand.
- If `openclaw.json` or an agent's `models.json` has comments or trailing commas, **Connect** replaces the whole file and your settings are only in its [backup](README.md#backups). Make it plain JSON first.
- If you add comments or trailing commas to `openclaw.json` while connected, the dashboard can't disconnect it and the API key stays in the file. With comments, it doesn't show the connection either. Make the file plain JSON, then use **Disconnect**.
