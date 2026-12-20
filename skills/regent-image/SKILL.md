---
name: regent-image
description: Generate images via Elizabeth's Proxy /v1/images/generations with OpenAI (GPT Image, DALL-E), Gemini, Codex, FLUX, MiniMax, Stability, SD WebUI, ComfyUI and other image models. Use when the user wants to create, generate, draw, or render an image, picture, or text-to-image (txt2img).
---

# Elizabeth's Proxy — Image Generation

Setup, auth and model discovery: https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent/SKILL.md.

## Endpoint

`POST $REGENT_URL/v1/images/generations`, in OpenAI's image format:

| Field | Required | Notes |
|---|---|---|
| `model` | yes | from `/v1/models/image` |
| `prompt` | yes | image description |

Every other field (`n`, `size`, `quality`, `style`, `response_format`, `output_format`, `image`, ...) depends on the model; its `params` (model info, entry skill) name the declared ones. Gemini declares none, yet reads `image` as an input image.

Add the query `?response_format=binary` to get the first image as raw bytes. When Regent gets no image bytes back (an empty result, a URL it can't download), the body is the JSON response instead.

## Examples

Save as `out`, then add the extension that matches the `Content-Type` curl prints (e.g. `.jpg` for `image/jpeg`, `.json` for `application/json`):

```bash
curl --fail -X POST "$REGENT_URL/v1/images/generations?response_format=binary" \
  -H "Authorization: Bearer $REGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"gemini/gemini-3-pro-image-preview","prompt":"watercolor mountains at sunrise"}' \
  --output out -w '%{content_type}\n'
```

JS (JSON response):

```js
const r = await fetch(`${process.env.REGENT_URL}/v1/images/generations`, {
  method: "POST",
  headers: { "Authorization": `Bearer ${process.env.REGENT_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ model: "openai/dall-e-3", prompt: "neon city", size: "1024x1024" }),
});
if (!r.ok) throw new Error(await r.text());
const { data } = await r.json();
console.log(data[0].url || data[0].b64_json.slice(0, 40));
```

## Response shape

Each image comes as a `url` or as base64 in `b64_json`, depending on the provider and `response_format`:

```json
{ "created": 1735000000, "data": [{ "url": "https://..." }] }
```

Regent passes image bytes through without conversion. It sets `Content-Type` from `output_format` (`jpg` or `jpeg` → `image/jpeg`, `webp` → `image/webp`, otherwise `image/png`) unless the provider adapter overrides it.
