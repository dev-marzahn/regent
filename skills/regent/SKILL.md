---
name: regent
description: Entry point for Elizabeth's Proxy, a self-hosted AI gateway with OpenAI-compatible REST for chat, embeddings, images, video, text-to-speech, speech-to-text, web search and web fetch. Use when the user mentions Elizabeth's Proxy or REGENT_URL, or wants AI without writing provider boilerplate. Covers setup, auth and model discovery, and indexes the capability skills; fetch a capability's SKILL.md from the URLs below when needed.
---

# Elizabeth's Proxy

A self-hosted AI gateway with an OpenAI-compatible REST API. It holds the provider accounts, so one key reaches many providers, and a combo serves several models under one name.

## Setup

```bash
export REGENT_URL="http://localhost:20128"   # default for the regent CLI and Docker, or your server's URL
export REGENT_KEY="sk-..."                   # Dashboard → Endpoint & Key → Keys
```

Send `Authorization: Bearer $REGENT_KEY` or `x-api-key: $REGENT_KEY` on `/v1` requests. For clients without a CLI token, remote requests with a missing or unknown key get 401 `{"error":"API key required for remote API access"}`. An active key past its expiry gets 401 `key_expired` even locally. Where a valid key is required, a paused key past its expiry gets the same 401 as an unknown key, not `key_expired`.

The following rules apply to direct requests with a loopback peer, an allowed loopback `Host`, no proxy forwarding headers and, if sent, an `Origin` with a loopback hostname:

- Chat completions and audio transcriptions require a valid key when [**Require API key**](../../docs/SECURITY.md#dashboard-and-host-boundaries) is on.
- `/v1/models` and the per-kind lists accept a missing or unknown key even with that setting on. In both cases the list has no per-key filter. For valid keys, see [API key isolation](../../docs/SECURITY.md#api-key-isolation).
- `/v1/models/info` accepts a missing or unknown key and looks up metadata without applying model restrictions.

Check the server without a key: `curl $REGENT_URL/api/health` returns `{"ok":true}`.

## Discover models

Each list includes combos of the requested kind. Which models appear depends on the dashboard connections:

- **No active connections:** the gateway lists matching models from the static catalog, plus custom chat models for `/v1/models`. A listing doesn't mean the gateway can run the model.
- **At least one active connection:** the gateway lists matching models from active providers and free providers that need no account. These include MiMo Code Free (`mmf`) and OpenCode Free (`oc`) for chat.

```bash
curl $REGENT_URL/v1/models -H "Authorization: Bearer $REGENT_KEY"   # chat models and combos
curl $REGENT_URL/v1/models/stt -H "Authorization: Bearer $REGENT_KEY"   # speech-to-text models
```

In place of `stt`, use `image`, `tts`, `embedding`, `image-to-text` or `web` (web search and fetch; each entry carries `kind: "webSearch"` or `"webFetch"`).

```json
{ "object": "list", "data": [
  { "id": "coding", "object": "model", "owned_by": "combo" },
  { "id": "openai/whisper-1", "object": "model", "owned_by": "openai" }
]}
```

Pass `data[].id` as the request's `model`. A model id is `<provider alias>/<model>`; a combo id is the combo's name. Chat entries can also carry `capabilities` and token limits. The exceptions:

- Web ids (`tavily/search`, `firecrawl/fetch`) don't work as `model`: send the provider alone (`tavily`).
- Speech-to-text and embeddings take no combo; send a model id.
- OpenAI TTS ids need a voice: see the text-to-speech skill.

`/v1/models/info` gives one model's details. Its `params` are the request fields the model's registry entry declares; the provider's adapter may read others. Add `&kind=` (`stt`, `tts`, `image`, `embedding`) when an id names more than one kind of model, as `gemini/gemini-2.5-pro` does:

```bash
curl "$REGENT_URL/v1/models/info?id=openai/whisper-1" -H "Authorization: Bearer $REGENT_KEY"
# {"id":"openai/whisper-1","name":"Whisper 1","kind":"stt","owned_by":"openai","endpoint":"/v1/audio/transcriptions","params":["language","response_format","temperature","prompt"]}
```

## Capability skills

When the user needs a capability, fetch its `SKILL.md`:

| Capability | Raw URL |
|---|---|
| Chat / code generation | https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent-chat/SKILL.md |
| Embeddings | https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent-embeddings/SKILL.md |
| Image generation | https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent-image/SKILL.md |
| Video generation | https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent-video/SKILL.md |
| Text-to-speech | https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent-tts/SKILL.md |
| Speech-to-text | https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent-stt/SKILL.md |
| Web search | https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent-web-search/SKILL.md |
| Web fetch (URL → markdown) | https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent-web-fetch/SKILL.md |

## Errors

Error bodies are `{"error":{"message":"..."}}`, the message naming the cause and quoting an upstream provider's error; the remote-access 401 above carries the message as `error` itself.

- 401 `Missing API key`, `Invalid API key` or `API key required for remote API access`: set `REGENT_KEY` to a key from Dashboard → Endpoint & Key.
- 429 or 503 with a `retry-after` header: the key's limit or budget is used up, or every account for the model is cooling down. Retry after that many seconds.
- 429 or 503 without `retry-after`: the message says why. A key limit that never resets needs a higher limit in the dashboard; a fusion combo whose panel models all failed needs those models fixed.
