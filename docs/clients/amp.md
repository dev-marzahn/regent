# Amp CLI

Point Sourcegraph's Amp CLI at Elizabeth's Proxy (`regent`) using OpenAI-compatible environment variables. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

Amp CLI uses guided setup in **CLI Tools** (there is no automatic **Connect** button). Export the base URL and API key in your shell and pass `--model`:

```bash
export OPENAI_API_KEY="YOUR_REGENT_API_KEY"
export OPENAI_BASE_URL="http://localhost:20128/v1"
amp --model "cc/claude-sonnet-5-5"
```

You can also pass a model alias you configured in Regent to `--model`.

## Known limits

- No one-click **Connect** or **Disconnect** in the dashboard; environment variables must be exported in your shell or profile.
