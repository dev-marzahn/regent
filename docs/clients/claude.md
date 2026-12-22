# Claude Code

Point Anthropic's Claude Code CLI at Elizabeth's Proxy (`regent`) over the Anthropic Messages API (`/v1/messages`). Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Claude Code → Connect** (or **Update**) merges the following fields into `~/.claude/settings.json` (preserving unrelated keys; also available via **Manual config**):

```json
{
  "hasCompletedOnboarding": true,
  "env": {
    "ANTHROPIC_BASE_URL": "http://localhost:20128/v1",
    "ANTHROPIC_AUTH_TOKEN": "YOUR_REGENT_API_KEY",
    "ANTHROPIC_DEFAULT_FABLE_MODEL": "cc/claude-fable-5",
    "ANTHROPIC_DEFAULT_OPUS_MODEL": "cc/claude-opus-5",
    "ANTHROPIC_DEFAULT_SONNET_MODEL": "cc/claude-sonnet-5",
    "ANTHROPIC_DEFAULT_HAIKU_MODEL": "cc/claude-haiku-4-5-20251001"
  }
}
```

Optional settings written when enabled in the dashboard:

- **Auto-compact window:** sets `env.CLAUDE_CODE_AUTO_COMPACT_WINDOW` (e.g. `"198000"`, `"298000"`, `"498000"`, `"698000"`). Setting it back to Default removes the key.
- **1M context:** appends `[1m]` to each mapped `ANTHROPIC_DEFAULT_*_MODEL` value.
- **Web search (Exa MCP):** writes `mcpServers.exa` into `~/.claude.json` (Claude Code reads MCP servers from `~/.claude.json`, not `settings.json`).

**Disconnect** removes the fields above and the auto-compact window from `~/.claude/settings.json`, plus `mcpServers.exa` from `~/.claude.json`, [where they are Regent's](README.md#what-disconnect-removes). It also removes the `x-regent-compact-model` line from `env.ANTHROPIC_CUSTOM_HEADERS`, and `_regentCompactRestore`. If that key is there, `env.CLAUDE_CODE_GATEWAY_HINT_HEADERS` and `precomputeCompactionEnabled` go back to the values saved in it, or are removed if there were none; if you changed one since, it stays. Your other headers and settings stay. Regent never overwrites or removes an `exa` server with settings of your own.

## Known limits

- If `~/.claude/settings.json` already contains an `ANTHROPIC_AUTH_TOKEN` other than the placeholder `sk_9router`, **Connect** / **Update** keeps the existing token instead of overwriting it. To replace it, use **Disconnect** first. If the token is still there, it isn't one Regent wrote: delete it by hand, then use **Connect**.
- In a setup Regent has no record of, **Disconnect** leaves `hasCompletedOnboarding` and also removes `ANTHROPIC_MODEL` and an `API_TIMEOUT_MS` of `"600000"`.
- Claude Code assumes a 200K context window unless the model string ends with `[1m]`. Only enable **1M context** for models that support it.
- Restart Claude Code after toggling **Web search (Exa MCP)**.
