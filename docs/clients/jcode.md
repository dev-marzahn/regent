# jcode

Point jcode at Elizabeth's Proxy (`regent`) as a named `regent` OpenAI-compatible provider profile. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → jcode → Connect** (or **Update**) updates two files. **Manual config** gives the text below; **Connect** writes the same `[providers.regent]` table without the `[[providers.regent.models]]` entries.

`~/.jcode/config.toml`:

```toml
[providers.regent]
type = "openai-compatible"
base_url = "http://localhost:20128/v1"
auth = "bearer"
api_key_env = "JCODE_REGENT_API_KEY"
env_file = "provider-regent.env"
default_model = "cc/claude-sonnet-5-5"
requires_api_key = true

[[providers.regent.models]]
id = "cc/claude-sonnet-5-5"
```

`~/.config/jcode/provider-regent.env` (`$XDG_CONFIG_HOME/jcode/` when that is set):

```dotenv
JCODE_REGENT_API_KEY="YOUR_REGENT_API_KEY"
```

Run jcode with the `regent` profile:

```bash
jcode --provider-profile regent
```

**Disconnect** deletes `[providers.regent]` (and any legacy `[providers.9router]`) from `~/.jcode/config.toml` and clears `JCODE_REGENT_API_KEY` from `provider-regent.env`.

## Known limits

- You must launch jcode with `--provider-profile regent` (or set it as your default profile) for it to use `[providers.regent]`.
- Select at least one model to enable **Connect**. It writes the first selection as `default_model` in `[providers.regent]`.
