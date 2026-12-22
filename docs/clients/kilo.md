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

**Disconnect** removes the values above from `"openai-compatible"` in `~/.local/share/kilo/auth.json` and from `kilocode.customProvider` and `kilocode.defaultModel` in VS Code's `settings.json`, [where they are Regent's](README.md#what-disconnect-removes). It drops an entry with nothing of yours left in it, and any legacy `regent` or `9router` entry in `auth.json`.

## Known limits

- **Connect** and **Disconnect** rewrite VS Code's `settings.json` as plain JSON. This drops comments and can drop settings near a syntax error, so copy the file yourself before **Connect**. Regent's [backup](README.md#backups) holds only the version before the last write, so a later **Update** or **Disconnect** can overwrite the original.
- If VS Code's `settings.json` can't be read or doesn't hold a JSON object, **Connect** and **Disconnect** skip it without an error. Check it for `kilocode.customProvider` after **Disconnect** and remove that entry by hand, because it can hold the API key.
- If VS Code's `settings.json` can't be written, **Connect** skips it and only writes `~/.local/share/kilo/auth.json`. **Disconnect** reports an error: remove `kilocode.customProvider` by hand, because it holds the API key.
