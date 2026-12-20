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

**Disconnect** deletes the `[openai]` section from `~/.codewhale/config.toml` (and removes the file if no other keys remain).

## Known limits

- **Connect** / **Update** overwrites the entire `[openai]` section of `~/.codewhale/config.toml`; any extra keys inside `[openai]` are replaced.
