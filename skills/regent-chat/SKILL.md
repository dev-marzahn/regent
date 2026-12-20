---
name: regent-chat
description: Chat / code generation via Elizabeth's Proxy in OpenAI /v1/chat/completions or Anthropic /v1/messages format, with streaming and fallback combos. Use when the user wants to ask an LLM, generate code, summarize text, or run prompts through Elizabeth's Proxy.
---

# Elizabeth's Proxy — Chat

Setup, auth and model discovery: https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent/SKILL.md.

## Endpoints

- `POST $REGENT_URL/v1/chat/completions`: OpenAI format
- `POST $REGENT_URL/v1/messages`: Anthropic format

Either endpoint serves any chat model.

## OpenAI format

```bash
curl -X POST $REGENT_URL/v1/chat/completions \
  -H "Authorization: Bearer $REGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"openai/gpt-5","messages":[{"role":"user","content":"Hi"}],"stream":false}'
```

JS (OpenAI SDK):

```js
import OpenAI from "openai";
const client = new OpenAI({ baseURL: `${process.env.REGENT_URL}/v1`, apiKey: process.env.REGENT_KEY });
const res = await client.chat.completions.create({
  model: "openai/gpt-5",
  messages: [{ role: "user", content: "Hi" }],
  stream: true,
});
for await (const chunk of res) process.stdout.write(chunk.choices[0]?.delta?.content || "");
```

## Anthropic format

```bash
curl -X POST $REGENT_URL/v1/messages \
  -H "Authorization: Bearer $REGENT_KEY" \
  -H "anthropic-version: 2023-06-01" \
  -H "Content-Type: application/json" \
  -d '{"model":"cc/claude-sonnet-5-5","max_tokens":1024,"messages":[{"role":"user","content":"Hi"}]}'
```

## Response shape

OpenAI (`/v1/chat/completions`):
```json
{ "id": "chatcmpl-...", "object": "chat.completion", "model": "gpt-5",
  "choices": [{ "index": 0, "message": { "role": "assistant", "content": "Hello!" }, "finish_reason": "stop" }],
  "usage": { "prompt_tokens": 8, "completion_tokens": 2, "total_tokens": 10 } }
```

Streaming (`stream:true`) emits SSE: `data: {choices:[{delta:{content:"..."}}]}\n\n` ... `data: [DONE]\n\n`.

Anthropic (`/v1/messages`):
```json
{ "id": "msg_...", "type": "message", "role": "assistant", "model": "claude-sonnet-5-5",
  "content": [{ "type": "text", "text": "Hello!" }],
  "stop_reason": "end_turn", "usage": { "input_tokens": 8, "output_tokens": 2 } }
```
