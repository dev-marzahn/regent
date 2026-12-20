---
name: regent-embeddings
description: Generate vector embeddings via Elizabeth's Proxy /v1/embeddings with OpenAI, Gemini, Mistral, Voyage, NVIDIA, GitHub and other embedding models, for RAG, semantic search and similarity. Use when the user wants embeddings, vectors, RAG, semantic search, or to embed text.
---

# Elizabeth's Proxy — Embeddings

Setup, auth and model discovery: https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent/SKILL.md.

## Endpoint

`POST $REGENT_URL/v1/embeddings`, in OpenAI's embeddings format; Regent turns Gemini's answer into OpenAI's shape:

| Field | Required | Notes |
|---|---|---|
| `model` | yes | from `/v1/models/embedding` |
| `input` | yes | a string or an array of strings |
| `encoding_format` | no | `float` (default) or `base64`; Gemini ignores it and returns floats |
| `dimensions` | no | output size, for models that support it (OpenAI `text-embedding-3-*`, Gemini) |

## Examples

```bash
curl -X POST $REGENT_URL/v1/embeddings \
  -H "Authorization: Bearer $REGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"openai/text-embedding-3-small","input":["hello","world"]}'
```

JS:

```js
const r = await fetch(`${process.env.REGENT_URL}/v1/embeddings`, {
  method: "POST",
  headers: { "Authorization": `Bearer ${process.env.REGENT_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ model: "gemini/text-embedding-004", input: "RAG chunk text" }),
});
const { data } = await r.json();
console.log(data[0].embedding.length);  // dimension
```

## Response shape

```json
{ "object": "list", "model": "text-embedding-3-small",
  "data": [
    { "object": "embedding", "index": 0, "embedding": [0.0123, -0.045, 0.0071] },
    { "object": "embedding", "index": 1, "embedding": [0.0298, 0.0114, -0.0062] }
  ],
  "usage": { "prompt_tokens": 5, "total_tokens": 5 } }
```

An array `input` embeds many texts in one request; providers cap how many.
