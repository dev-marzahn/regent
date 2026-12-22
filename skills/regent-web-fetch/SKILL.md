---
name: regent-web-fetch
description: Fetch URL → markdown / text / HTML via Elizabeth's Proxy /v1/web/fetch using Firecrawl, Jina Reader, Tavily, Exa, Ollama Cloud or TinyFish. Use when the user wants to scrape a webpage, extract URL content, read an article, or convert a URL to markdown.
---

# Elizabeth's Proxy — Web Fetch

Setup, auth and model discovery: https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent/SKILL.md.

## Choose a provider

`model` is a listed `webFetch` id. Each provider returns some formats, and any other `format` gets a 400 that names the supported ones:

| `model` | `format` | Beyond the page text |
|---|---|---|
| `exa/fetch` | `markdown` or `text`, the same plain text for both | `title` |
| `firecrawl/fetch` | `markdown`, `html` | `title` |
| `jina-reader/fetch` | `markdown`, `text`, `html` | `title` |
| `ollama/fetch` | `markdown` | `title`, `links` |
| `tavily/fetch` | `markdown`, `text` | |
| `tinyfish/fetch` | `markdown`, `html` | `title`, `links`, `metadata` |

## Endpoint

`POST $REGENT_URL/v1/web/fetch`

| Field | Required | Notes |
|---|---|---|
| `model` | yes | see above |
| `url` | yes | a public address; private and internal ones get a 400 |
| `format` | no | default `markdown` |
| `max_characters` | no | cuts the text to this length; omit it or send `0` for the whole page |

## Examples

```bash
curl -X POST "$REGENT_URL/v1/web/fetch" \
  -H "Authorization: Bearer $REGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"ollama/fetch","url":"https://example.com"}'
```

JS:

```js
const r = await fetch(`${process.env.REGENT_URL}/v1/web/fetch`, {
  method: "POST",
  headers: { "Authorization": `Bearer ${process.env.REGENT_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ model: "firecrawl/fetch", url: "https://example.com", format: "html", max_characters: 5000 }),
});
if (!r.ok) throw new Error(await r.text());
const { title, content } = await r.json();
console.log(title, content.length, content.text);
```

## Response shape

The Ollama Cloud request above returns:

```json
{
  "provider": "ollama",
  "url": "https://example.com",
  "title": "Example Domain",
  "content": { "format": "markdown", "text": "# Example Domain\n\nThis page is for documentation examples.", "length": 58 },
  "metadata": { "author": null, "published_at": null, "language": null },
  "usage": { "fetch_cost_usd": null },
  "metrics": { "response_time_ms": 5, "upstream_latency_ms": 5 },
  "links": ["https://example.com/related"]
}
```

`title` and the `metadata` fields are `null` when the provider doesn't return them.
