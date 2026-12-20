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

**Disconnect** deletes the `[openai]` section from `~/.forge/config.toml` (and removes the file if no other keys remain).

## Known limits

- **Connect** / **Update** overwrites the entire `[openai]` section of `~/.forge/config.toml`; any extra keys inside `[openai]` are replaced.
