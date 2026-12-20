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

When `better-sqlite3` is available, **Connect** also updates the `regent` row in `~/.omp/agent/agent.db` (`auth_credentials` table) on a best-effort basis; `models.yml` is the primary config.

Run `omp` and pick any discovered model under `regent` with `/model`.

Inspect `models.yml` after **Update** or **Disconnect**. Regent can remove the provider heading but leave its nested fields, including `apiKey`. Remove any leftover credentials by hand.

## Known limits

- Model auto-discovery queries `/v1/models`; if the API key has a model/combo allow-list, only allowed models appear in `/model`.
- **Disconnect** leaves the optional `auth_credentials` row in `agent.db`.
