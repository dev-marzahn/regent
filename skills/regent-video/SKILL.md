---
name: regent-video
description: Generate videos via Elizabeth's Proxy /v1/videos/generations using xAI Grok Imagine (grok-imagine-video). Async job flow - submit, poll request_id until done, download MP4. Use when the user wants to create, generate, or render a video, text-to-video (txt2vid), or image-to-video.
---

# Elizabeth's Proxy — Video Generation (xAI Grok Imagine)

Setup and auth: https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent/SKILL.md.

Requires a connected **xAI account** in the Elizabeth's Proxy dashboard, signed in with xAI OAuth or added with an **xAI API key** from console.x.ai.

## Endpoints (async job flow)

Video generation is **asynchronous**: the POST returns a `request_id` immediately, then you poll until the job's `status` is `done` or `completed` (success), or `failed`, `error`, `expired` or `cancelled`.

| Endpoint | Purpose |
|---|---|
| `POST /v1/videos/generations` | text-to-video / image-to-video |
| `POST /v1/videos/edits` | edit an existing video |
| `POST /v1/videos/extensions` | extend an existing video |
| `GET /v1/videos/{request_id}` | poll job status |

Regent strips the `xai/` prefix from `model` and passes the rest to xAI unchanged; xAI's reference lists the values each field takes: https://docs.x.ai/developers/rest-api-reference/inference/videos

| Field | Required | Notes |
|---|---|---|
| `model` | yes | `xai/grok-imagine-video`; a key limited to some models is refused without it |
| `prompt` | yes for T2V | video description |
| `duration` | no | seconds |
| `aspect_ratio` | no | e.g. `16:9` |
| `resolution` | no | e.g. `720p` |
| `image` | no | `{ "url": "https://… or data:image/…;base64,…" }` for image-to-video |
| `video` | edits/extensions | `{ "url": "…mp4" }` |

## Examples

Submit a job (`-i` prints the response headers too):

```bash
curl -i -X POST "$REGENT_URL/v1/videos/generations" \
  -H "Authorization: Bearer $REGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"xai/grok-imagine-video","prompt":"A cinematic tracking shot through a neon city at night","duration":8,"aspect_ratio":"16:9","resolution":"720p"}'
# → x-regent-connection-id: <id>
# → {"request_id":"abc123"}
```

Jobs are account-bound upstream. Poll with the create response's `x-regent-connection-id` as `x-connection-id`, so Regent asks the account that made the job; when that account is unavailable, Regent picks another:

```bash
curl "$REGENT_URL/v1/videos/abc123" \
  -H "Authorization: Bearer $REGENT_KEY" \
  -H "x-connection-id: <id from create response>"
# → {"status":"pending","progress":42}
# → {"status":"done","video":{"url":"https://…mp4","duration":8},"model":"grok-imagine-video"}
# → {"status":"failed","error":{"code":"…","message":"…"}}
```

Download: fetch `video.url` from the successful response.

## CLI one-shot

```bash
REGENT_API_KEY="$REGENT_KEY" regent xai video \
  --prompt "A cinematic tracking shot through a neon city at night" \
  --output video.mp4
# options: --model --duration --aspect-ratio --resolution --image --timeout --host --port --api-key
```

Talks to the gateway on `127.0.0.1:20128` unless `--host` / `--port` say otherwise. Submits, polls with progress, downloads to `video.mp4.part`, atomically renames on success. Ctrl+C cancels cleanly; non-zero exit on failure.

## Notes & limits

- A creation POST moves to another account only when xAI refused it with 401, 403 or 429, before any job exists (an OAuth account first refreshes its token and retries once on 401 or 403). Any other upstream error comes back with its status and xAI's message; a network failure comes back as 502. So one request never creates and bills two videos.
- There is no `/v1/models/video` list. Use the model ID in the table above.
- xAI OAuth tokens reach the same `api.x.ai/v1/videos` endpoints as API keys; xAI decides whether an account's plan includes video.
