# ForgeCode

Point ForgeCode (`forge`) at Elizabeth's Proxy (`regent`) via the `[openai]` section in its TOML config. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → ForgeCode → Connect** (or **Update**) merges the `[openai]` table into `~/.forge/config.toml`:

```toml
# Forge config — managed by Elizabeth's Proxy

[openai]
api_key = "YOUR_REGENT_API_KEY"
base_url = "http://localhost:20128/v1"
model = "cc/claude-sonnet-5-5"
```

**Disconnect** removes `api_key`, `base_url` and `model` from `[openai]`, [where they are Regent's](README.md#what-disconnect-removes), and the header comment. Your other keys stay, also those in `[openai]`. It deletes the file if no keys remain.

## Known limits

- **Connect** and **Disconnect** rewrite `~/.forge/config.toml` without your comments, unless [Regent can't read it](README.md#files-regent-cant-read).
