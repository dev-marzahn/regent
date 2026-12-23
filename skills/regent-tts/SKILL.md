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
| ElevenLabs | `el/<model_id>/<voice_id>`, or `el/<voice_id>` with `eleven_flash_v2_5`; a [model you add](#add-a-model) also works as `el/<model_id>`, with the voice Eldrin. ElevenLabs refuses Eldrin on a free plan: name a voice your plan allows |
| Edge TTS (no account) | `edge-tts/<voice>`, e.g. `edge-tts/en-US-AriaNeural` |
| Google TTS (no account) | `google-tts/<language code>`, e.g. `google-tts/en` |
| A macOS server's own voices (no account; needs `say` and `ffmpeg` there) | `local-device/<voice>`, e.g. `local-device/Albert` |

For other providers, use an id from `/v1/models/tts`. That list leaves out the built-in models of ElevenLabs, Fish Audio and Inworld. The dashboard shows them under **Models** on the provider's page in **Media Providers → Speech**: send the id shown there with a voice, `<id>/<voice>`, e.g. `inworld/inworld-tts-1.5-max/Ashley`.

List Edge TTS or local-device voices with ready-made `model` values (`provider` is `edge-tts` or `local-device`; `lang` is optional):

```bash
curl "$REGENT_URL/v1/audio/voices?provider=edge-tts&lang=en" -H "Authorization: Bearer $REGENT_KEY" | jq '.data[].model'
```

### Add a model

If a provider has a speech model that neither `/v1/models/tts` nor its **Models** section shows, add it in the dashboard; an API key can't.

1. Open **Media Providers → Speech** and pick the provider.
2. Under **Models**, press **Add model**.
3. Enter the provider's own id for the model as **Model ID** and press **Add Model**.

While the provider has an active account, `/v1/models/tts` lists the model. Send the id shown there, e.g. `openai/<model>`, as `model`. It speaks with a default voice; `<id>/<voice>` picks another. On OpenRouter, always name a voice: Regent has no default for a model you add there.

Some providers have no **Models** section on their Speech page:

- The model is the voice, so there is none to add: Edge TTS, Google TTS and Local Device.
- The API takes no model, so there is none to add: xAI, where you only choose the voice, as in `xai/grok-tts/<voice>`.
- Regent can't send speech to it: AWS Polly.

## Endpoint

`POST $REGENT_URL/v1/audio/speech`

| Field | Required | Notes |
|---|---|---|
| `model` | yes | see above |
| `input` | yes | text to speak |
| `response_format` | no | `json` for base64 in JSON; ElevenLabs also takes `mp3`, `opus`, `wav` or `pcm`, xAI `mp3`, `wav`, `pcm`, `mulaw`, `ulaw` or `alaw`, and Ollama Local `wav` or `pcm`; OpenRouter and Self-hosted TTS get any other value as you send it. Also accepted as a query parameter |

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
