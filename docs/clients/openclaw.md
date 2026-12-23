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
      },
      "models": {
        "regent/cc/claude-sonnet-5-5": {}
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

A model you pick for an agent is also listed in `agents.defaults.models` (as `"regent/<model>": {}`) and in the `regent` provider's `models`, after the default model.

**Connect** also writes two things for agents that **Manual config** leaves out:

- In `agents.list`, a model you pick for an agent replaces its primary model. Fallbacks stay as they are.
- For every agent with an `agentDir`, it adds `providers.regent` to `<agentDir>/models.json`.

An agent whose picker is empty follows the default model, also after an **Update** changes it, unless `agents.list` gives the agent a model of another provider. If you empty the picker and then use **Update**, the model that your pick replaced comes back, or the agent follows the default if there was none.

**Disconnect** removes the `regent` provider, API key included, from `openclaw.json` and from the `models.json` of every agent in `agents.list`, and all `regent/*` entries from `agents.defaults.models`. Where the default or an agent's primary model points at `regent/*`, the model that **Connect** replaced comes back, or the setting goes if there was none. A model of another provider that you set after connecting stays, and so do your other settings. **Disconnect** deletes a file with nothing else left in it, but not an agent folder that **Connect** created.

If an agent's `models.json` can't be written, **Disconnect** names the file in an error and leaves `openclaw.json` connected. Make the file writable, then use **Disconnect** again.

## Known limits

- If you delete an agent or change its `agentDir` while connected, its old `models.json` keeps the API key after **Disconnect**. Delete `providers.regent` from that file by hand, and any `models.json.regent.bak` next to it.
- After a **Disconnect** in version 102.11.0 or older, agent files can still hold the API key. Use **Connect**, then **Disconnect** to remove it.
- An **Update** in version 102.11.0 or older could save the default model as an agent's own, so the agent stays on it when the default changes. To free the agent, empty its picker, then use **Update**.
- **Disconnect** leaves `regent/*` models that you added as fallbacks. Delete them by hand.
- A comment in `openclaw.json` or an agent's `models.json` stops **Connect** and **Disconnect**: see [Files Regent can't read](README.md#files-regent-cant-read).
