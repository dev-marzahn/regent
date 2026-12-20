# Kilo Code

Point Kilo Code (CLI and VS Code extension) at Elizabeth's Proxy (`regent`) as an OpenAI-compatible provider. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Kilo Code → Connect** (or **Update**) merges `"openai-compatible"` into `~/.local/share/kilo/auth.json` (also available via **Manual config**):

```json
{
  "openai-compatible": {
    "type": "api-key",
    "apiKey": "YOUR_REGENT_API_KEY",
    "baseUrl": "http://localhost:20128/v1",
    "model": "cc/claude-sonnet-5-5"
  }
}
```

**Connect** also performs a best-effort update of VS Code's user `settings.json` (`~/Library/Application Support/Code/User/settings.json` on macOS, `%APPDATA%\Code\User\settings.json` on Windows, `$XDG_CONFIG_HOME/Code/User/settings.json`, default `~/.config/Code/User/settings.json`, on Linux):

```json
{
  "kilocode.customProvider": {
    "name": "Elizabeth's Proxy",
    "baseURL": "http://localhost:20128/v1",
    "apiKey": "YOUR_REGENT_API_KEY"
  },
  "kilocode.defaultModel": "cc/claude-sonnet-5-5"
}
```

**Disconnect** removes `"openai-compatible"` (and any legacy `regent`/`9router` keys) from `~/.local/share/kilo/auth.json`, and deletes `kilocode.customProvider` and `kilocode.defaultModel` from VS Code's `settings.json`.

## Known limits

- If VS Code's `settings.json` is not valid JSONC or is not writable, **Connect** skips updating VS Code and only writes `~/.local/share/kilo/auth.json`.
