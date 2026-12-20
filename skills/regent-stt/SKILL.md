---
name: regent-stt
description: Speech-to-text via Elizabeth's Proxy /v1/audio/transcriptions with OpenAI Whisper, Groq, Gemini, Deepgram, AssemblyAI, ElevenLabs, Hugging Face and other models. Use when the user wants to transcribe audio, convert speech to text, or get subtitles from audio files.
---

# Elizabeth's Proxy — Speech-to-Text

Setup, auth and model discovery: https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent/SKILL.md.

## Endpoint

`POST $REGENT_URL/v1/audio/transcriptions`, OpenAI Whisper compatible, as `multipart/form-data`:

| Field | Required | Notes |
|---|---|---|
| `model` | yes | from `/v1/models/stt` |
| `file` | yes | the audio file |

The other fields (`language`, `prompt`, `response_format`, `temperature`, ElevenLabs' `diarize`, ...) depend on the model: see its `params` in the model info, looked up with `&kind=stt`.

## Examples

```bash
curl -X POST "$REGENT_URL/v1/audio/transcriptions" \
  -H "Authorization: Bearer $REGENT_KEY" \
  -F "model=openai/whisper-1" \
  -F "file=@audio.mp3" \
  -F "language=en"
```

JS (Node):

```js
import { readFile } from "node:fs/promises";
const form = new FormData();
form.append("model", "groq/whisper-large-v3-turbo");
form.append("file", new Blob([await readFile("audio.mp3")]), "audio.mp3");
const r = await fetch(`${process.env.REGENT_URL}/v1/audio/transcriptions`, {
  method: "POST",
  headers: { "Authorization": `Bearer ${process.env.REGENT_KEY}` },
  body: form,
});
const { text } = await r.json();
console.log(text);
```

## Response shape

```json
{ "text": "Hello, this is a recording." }
```

OpenAI and Groq models return what their API gives for the `response_format` asked (`json`, `text`, `verbose_json`, `srt`, `vtt`); ElevenLabs' `text`, `srt` and `vtt` come back as plain text.
