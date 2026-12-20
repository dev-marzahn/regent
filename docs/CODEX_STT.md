# Codex OAuth transcription

Regent can transcribe audio through a ChatGPT account signed in as an OpenAI Codex provider. Sign the account in under **Providers → OpenAI Codex**; **Media Providers → Transcription → OpenAI Codex** uses those sign-ins, and an OpenAI API key can't stand in for them.

```sh
curl http://localhost:20128/v1/audio/transcriptions \
  -H "Authorization: Bearer YOUR_REGENT_KEY" \
  -F "model=cx/transcribe" \
  -F "file=@audio.wav" \
  -F "response_format=json"
```

The model is `cx/transcribe`, or `codex/transcribe` in full. The answer is `{"text":"..."}` for `response_format=json` (the default) or plain text for `text`. Any other form field, a repeated field, another response format, or a non-empty `language`, `prompt` or `temperature` gets HTTP 400: there are no timestamps, language choice, prompt, temperature, subtitles or verbose JSON.

## Audio

The server needs `ffmpeg` (the Docker image has it). Regent converts the upload locally to mono 24 kHz PCM16 WAV and sends it, as a multipart request holding only the file, to ChatGPT's internal `/backend-api/transcribe` endpoint. ffmpeg may read only local files and pipes, and only the `wav`, `mp3`, `mov`, `matroska`, `webm`, `ogg`, `flac` and `aac` containers; it takes the first audio stream.

| Limit | Value | Refusal |
|---|---|---|
| Upload size | 25 MiB | 413 |
| Decoded audio | 120 seconds | 400 |
| ffmpeg conversion | 15 seconds | 400 when the timeout kills ffmpeg |
| One attempt, conversion and upload | 60 seconds | 504 |
| Conversions and transcriptions in one process | 2 at a time | 503 |
| Transcriptions per API key | 1 at a time | 429 |

Missing `ffmpeg` gets 503. Regent uses a private temporary directory for the audio and attempts cleanup after the request.

## Keys, accounts and usage

The per-key slot follows the stored key, not the bearer string: requests without a valid, active key (no key, a paused key, or a made-up bearer while **Require API key** is off) share one slot. Regent's own refusals, and a 400, 413 or 504 from Codex, never mark the Codex account unavailable. Each successful transcription is a usage row against the calling key, so request-limit budgets and customer charges count it.

After a Codex 401, Regent attempts refresh if the account has a refresh token and the client hasn't aborted. It retries once if the access token changes.

A non-strict proxy failure can send the audio over a direct connection. Use a strict proxy if direct fallback is unacceptable. Regent skips the account on proxy resolution errors (`source: "error"`) or `PROXY_UNAVAILABLE`. The transcription request sets `strictTls`.

## Risk

The endpoint is an internal, undocumented ChatGPT service, not OpenAI's supported audio API: it, and which accounts may use it, can change without notice. Audio leaves the server for the chosen ChatGPT account; send only audio you have consent to share. Never expose a gateway without authentication. The shared transcription handler parses the whole upload before the 25 MiB check, so put an upload limit on the ingress of an internet-facing deployment.
