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

Send the key on every request as `Authorization: Bearer $REGENT_KEY` (`x-api-key: $REGENT_KEY` works too). A request from another machine without a valid key gets 401 `{"error":"API key required for remote API access"}`. A request from the server's own machine needs the key only while "Require API key" is on (the default, same dashboard page).

Check the server: `curl $REGENT_URL/api/health` returns `{"ok":true}`.

## Discover models

Each list holds the models of the provider accounts connected in the dashboard, plus the combos. Send the key, so a key limited to some models sees only those:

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

Pass `data[].id` as the request's `model`. A model id is `<provider alias>/<model>`; a combo id is the combo's name. Chat entries also carry `capabilities` and token limits. The exceptions:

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
