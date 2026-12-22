# CodeWhale

Point CodeWhale at Elizabeth's Proxy (`regent`) via the `[openai]` section in its TOML config. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → CodeWhale → Connect** (or **Update**) merges the `[openai]` table into `~/.codewhale/config.toml`:

```toml
# CodeWhale config — managed by Elizabeth's Proxy

[openai]
base_url = "http://localhost:20128/v1"
api_key = "YOUR_REGENT_API_KEY"
model = "deepseek/deepseek-chat"
```

**Disconnect** removes `base_url`, `api_key` and `model` from `[openai]`, [where they are Regent's](README.md#what-disconnect-removes), and the header comment. Your other keys stay, also those in `[openai]`. It deletes the file if no keys remain.

## Known limits

- **Connect** and **Disconnect** rewrite `~/.codewhale/config.toml` without your comments, unless [Regent can't read it](README.md#files-regent-cant-read).
