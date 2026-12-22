# Oh My Pi

Point Oh My Pi (`omp`) at Elizabeth's Proxy (`regent`) with proxy model auto-discovery. Base URL, API key and model names: [Client Tools](README.md).

## Configuration

**CLI Tools → Oh My Pi → Connect** (or **Update**) writes the `regent` provider block into `~/.omp/agent/models.yml`:

```yaml
providers:
  regent:
    baseUrl: "http://localhost:20128/v1"
    apiKey: "YOUR_REGENT_API_KEY"
    api: openai-completions
    authHeader: true
    disableStrictTools: true
    discovery:
      type: proxy
```

If `~/.omp/agent/agent.db` has an `auth_credentials` table, **Connect** also tries to replace the `regent` row there; `models.yml` is the primary config.

**Connect** and **Update** don't ask for a model. Run `omp` and pick any discovered model under `regent` with `/model`.

**Disconnect** removes the `regent` provider (and any legacy `9router` one) from `models.yml` and its row from `agent.db`. Your other providers and credentials stay. It deletes `models.yml` if nothing else is left in it.

After any **Disconnect**, your API key can remain in the [backup](README.md#backups) of `models.yml`.

If you disconnected with version 102.11.0 or older, the key can also still be in `models.yml` or `agent.db`. Use **Disconnect** once more, or **Connect** and then **Disconnect** if the dashboard shows no connection.

## Known limits

- Model auto-discovery queries `/v1/models`; if the API key has a model/combo allow-list, only allowed models appear in `/model`.
- **Connect**, **Update** and **Disconnect** leave a `models.yml` they can't edit safely as it was and say why.
- If Regent can't clean `agent.db`, the error says that an old key may remain and what to do: close Oh My Pi and try again, or run the server on Node.js 22.13 or newer.
