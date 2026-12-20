# Demo Mode

Run Elizabeth's Proxy with `REGENT_DEMO=1` to explore the dashboard and API using seeded fake data, without real provider keys or outbound provider calls.

## Run locally in Docker

Use an empty database. Do not mount your data folder: visitors can read dashboard data without signing in. If the registry has no `latest` tag, use the local build below.

```bash
docker run --rm \
  -p 20128:20128 \
  -e REGENT_DEMO=1 \
  --name regent-demo \
  ghcr.io/dev-marzahn/regent:latest
```

Open [http://localhost:20128](http://localhost:20128).

To build and run from a local checkout instead:

```bash
docker build -t regent:demo .
docker run --rm \
  -p 20128:20128 \
  -e REGENT_DEMO=1 \
  --name regent-demo \
  regent:demo
```

If you expose the demo container under a hostname other than `localhost`, add it to `ALLOWED_HOSTS` (for example `-e ALLOWED_HOSTS=demo.example.com`).

## Try the API

Choose a demo key:

| Name              | Key                                  |
| ----------------- | ------------------------------------ |
| Laptop (demo)     | `sk-regent-demo-laptop-0000000000`   |
| CI runner (demo)  | `sk-regent-demo-ci-000000000000000`  |
| Team share (demo) | `sk-regent-demo-team-00000000000000` |

Send a chat completion request to test the canned responder (streaming and non-streaming both work, and no outbound provider call is made):

```bash
curl http://localhost:20128/v1/chat/completions \
  -H "Content-Type: application/json" \
  -H "Authorization: Bearer sk-regent-demo-laptop-0000000000" \
  -d '{
    "model": "demo-smart",
    "messages": [{"role": "user", "content": "Hello from demo mode"}]
  }'
```

Anthropic (`/v1/messages`), OpenAI Responses (`/v1/responses`), Embeddings (`/v1/embeddings`), Gemini (`/v1beta/models/<model>:generateContent`), and the dashboard Playground (`/api/dashboard/chat/completions`) are also answered by the canned responder.

## What demo mode seeds

On startup against an empty database, `REGENT_DEMO=1` seeds deterministic fake data:

- Provider connections (API-key and OAuth accounts in active, rate-limited, error, and paused states)
- A custom OpenAI-compatible provider node and media providers
- Combos (`demo-fast`, `demo-smart`, `coding`, `cheap-bulk`, `subscriptions`, `search-combo`)
- Customer price plans, budgets, proxy pools, request pipelines, 30 days of usage history, and request-inspector entries

## What the demo checks

- **Database:** On first use, Regent checks selected tables for existing data. On reuse, it checks the seed version, selected IDs and combo names, and that connections and keys exist. These checks miss edits such as renaming a demo key.
- **Dashboard:** After the [Host check](SECURITY.md#dashboard-and-host-boundaries), visitors can browse allowed reads. Dashboard API writes return `403`. The canned Playground POST must pass the [origin check](SECURITY.md#origin-check).
- **Model APIs:** Remote requests without credentials get `401` before demo routing, except for `OPTIONS` preflights. After that gate, the demo serves the canned POSTs above and model lists (`GET` or `HEAD` on `/v1/models` and `/v1beta/models`). Unsupported calls such as `POST /v1/web/fetch` return `403`.
