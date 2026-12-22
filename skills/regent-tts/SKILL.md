---
name: regent-tts
description: Text-to-speech via Elizabeth's Proxy /v1/audio/speech with OpenAI, ElevenLabs, Edge TTS, Google TTS, Gemini, Inworld and other voices. Use when the user wants to convert text to speech, generate audio, voiceover, narrate, or read text aloud.
---

# Elizabeth's Proxy — Text-to-Speech

Setup, auth and model discovery: https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent/SKILL.md.

## Choose a voice

The request's `model` names the model and the voice together:

| Provider | `model` |
|---|---|
| OpenAI | `openai/<model>`, e.g. `openai/tts-1`, speaks with `alloy`; `openai/<model>/<voice>`, e.g. `openai/tts-1/nova`, picks the voice; `openai/<voice>` uses `gpt-4o-mini-tts` |
| ElevenLabs | `el/<model_id>/<voice_id>`, or `el/<voice_id>` with `eleven_flash_v2_5`; a custom model of type `tts` also works as `el/<model_id>`, with the voice Eldrin. `POST /api/models/custom` with `{"providerAlias":"el","id":"<model_id>","type":"tts"}` creates one (a dashboard route: an API key doesn't authorize it), and `/v1/models/tts` lists it while an ElevenLabs account is connected. ElevenLabs refuses Eldrin on a free plan: name a voice your plan allows |
| Edge TTS (no account) | `edge-tts/<voice>`, e.g. `edge-tts/en-US-AriaNeural` |
| Google TTS (no account) | `google-tts/<language code>`, e.g. `google-tts/en` |
| A macOS server's own voices (no account; needs `say` and `ffmpeg` there) | `local-device/<voice>`, e.g. `local-device/Albert` |

For other providers, use an id from `/v1/models/tts`. List Edge TTS or local-device voices with ready-made `model` values (`provider` is `edge-tts` or `local-device`; `lang` is optional):

```bash
curl "$REGENT_URL/v1/audio/voices?provider=edge-tts&lang=en" -H "Authorization: Bearer $REGENT_KEY" | jq '.data[].model'
```

## Endpoint

`POST $REGENT_URL/v1/audio/speech`

| Field | Required | Notes |
|---|---|---|
| `model` | yes | see above |
| `input` | yes | text to speak |
| `response_format` | no | `json` for base64 in JSON; ElevenLabs also takes `mp3`, `opus`, `wav` or `pcm`; also accepted as a query parameter |

## Examples

Save an MP3 (OpenAI, ElevenLabs, Edge TTS, Google TTS and local-device give MP3 by default):

```bash
curl --fail -X POST "$REGENT_URL/v1/audio/speech" \
  -H "Authorization: Bearer $REGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"openai/gpt-4o-mini-tts","input":"Hello world"}' \
  --output speech.mp3
```

JS (save a file):

```js
import { writeFile } from "node:fs/promises";
const r = await fetch(`${process.env.REGENT_URL}/v1/audio/speech`, {
  method: "POST",
  headers: { "Authorization": `Bearer ${process.env.REGENT_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ model: "edge-tts/en-US-AriaNeural", input: "Hello world" }),
});
if (!r.ok) throw new Error(await r.text());
await writeFile("speech.mp3", Buffer.from(await r.arrayBuffer()));
```

## Response shape

By default the body is the audio itself, `Content-Type` naming its format (`audio/mp3` from the providers above, `audio/wav` from Gemini). With `response_format=json`:

```json
{ "audio": "SUQzBAAAA...", "format": "mp3" }
```
