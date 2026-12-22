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

**Disconnect** removes `[providers.regent]` (and any legacy `[providers.9router]`), with everything in it, from `~/.jcode/config.toml`, and the API key's line from `provider-regent.env` (and a legacy `provider-9router.env`). It deletes a file with nothing else left in it. Your other providers, variables and comments stay. So does a bare `[providers]` header, which you can delete.

## Known limits

- If `config.toml` isn't valid TOML, **Connect** replaces the whole file and your settings are only in its [backup](README.md#backups), while **Disconnect** removes the API key but leaves `config.toml` as it is. Fix the file first.
- If `config.toml` holds all providers in one inline table (`providers = { … }`), **Connect** and **Disconnect** drop the file's comments.
- You must launch jcode with `--provider-profile regent` (or set it as your default profile) for it to use `[providers.regent]`.
- Select at least one model to enable **Connect**. It writes the first selection as `default_model` in `[providers.regent]`.
