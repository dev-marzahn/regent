---
name: regent-web-search
description: Web and X search via Elizabeth's Proxy /v1/search with Tavily, Exa, Brave, Serper, SearXNG, Google PSE, Linkup, SearchAPI, You.com, TinyFish, Perplexity, Xquik and others. Use when the user wants to search the web, find articles or news, or search public X posts.
---

# Elizabeth's Proxy — Web Search

Setup, auth and model discovery: https://raw.githubusercontent.com/dev-marzahn/regent/refs/heads/master/skills/regent/SKILL.md.

## Choose a provider

- **Search APIs** are the listed `webSearch` ids, such as `tavily/search`. Model info gives each one's `maxResults` cap. Two also work without a connection of their own, but then aren't listed: `searxng/search` with `SEARXNG_URL` set on the server, and `ollama-search/search` with an Ollama Cloud (`ollama`) connection.
- **Chat models that search** write an `answer` and return the sources they cite as `results`: `antigravity/search`, `gemini/search`, `kimi/search`, `minimax/search`, `perplexity/search`, `perplexity-agent/search`, `xai/search`. They need a connection to that provider. The list and model info leave these ids out.

## Endpoint

`POST $REGENT_URL/v1/search`

| Field | Required | Notes |
|---|---|---|
| `model` | yes | see above |
| `query` | yes | search query |
| `max_results` | no | default 5 for search APIs, 10 for chat models |

Chat models ignore the other fields. Search APIs use a field only when its row names them, and ignore it otherwise. Go by this table, not by model info's `params` and `searchTypes`: `gpse/search` has `news` in its `searchTypes` but always searches the web. `xquik/search` always searches X posts and needs no `search_type`.

| Field | Value | Used by |
|---|---|---|
| `search_type` | `web` (default) or `news`; `tinyfish` also takes `research_paper` | `brave`, `exa`, `searchapi`, `searxng`, `serper`, `tavily`, `tinyfish`, `youcom` |
| `country` | string, passed to the provider | `brave`, `gpse`, `ollama-search`, `searchapi`, `serper`, `tavily`, `tinyfish`, `youcom` |
| `language` | string, passed to the provider | `brave`, `gpse`, `ollama-search`, `searchapi`, `searxng`, `serper`, `tinyfish`, `xquik`, `youcom` |
| `time_range` | `day`, `week`, `month` or `year` | `gpse`, `linkup`, `searxng`, `youcom` |
| `domain_filter` | array of domains; a leading `-` excludes one | `exa`, `linkup`, `tavily`, `tinyfish`, `youcom` |
| `offset` | results to skip, an integer from 0 to 100 | `desearch` |
| | results to skip, up to 90 | `gpse` |
| | results to skip, up to 109; `offset % 10 + max_results` must be at most 10 | `tinyfish` |
| | results to skip, a multiple of `max_results`, up to 9 times it | `youcom` |
| | selects the provider's page `floor(offset / max_results) + 1`; the provider sets the page size, so this is not an exact skip | `searchapi`, `searxng` |
| `content_options` | `{"full_page":true,"format":"markdown"}` for page content in each result | `youcom` |
| `provider_options` | `cx` (Google's search engine id, required) | `gpse` |
| | `depth`: `fast`, `standard` (default) or `deep` | `linkup` |
| | `queryType`: `Latest` or `Top`; `cursor` | `xquik` |

## Examples

```bash
curl -X POST "$REGENT_URL/v1/search" \
  -H "Authorization: Bearer $REGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"tavily/search","query":"open source AI gateway","max_results":1}'
```

JS:

```js
const r = await fetch(`${process.env.REGENT_URL}/v1/search`, {
  method: "POST",
  headers: { "Authorization": `Bearer ${process.env.REGENT_KEY}`, "Content-Type": "application/json" },
  body: JSON.stringify({ model: "exa/search", query: "LLM benchmarks", search_type: "news", domain_filter: ["-example.com"] }),
});
if (!r.ok) throw new Error(await r.text());
const { results } = await r.json();
for (const { title, url } of results) console.log(title, url);
```

X posts, with X's search operators in `query`:

```bash
curl -X POST "$REGENT_URL/v1/search" \
  -H "Authorization: Bearer $REGENT_KEY" \
  -H "Content-Type: application/json" \
  -d '{"model":"xquik/search","query":"from:github release","max_results":10,"provider_options":{"queryType":"Latest"}}'
```

Xquik responses add `pagination` and count one credit per returned post. For the next page, send `next_cursor` as `provider_options.cursor`:

```json
{
  "pagination": { "has_more": true, "next_cursor": "cursor-2" },
  "usage": { "queries_used": 1, "search_cost_usd": null, "provider_credits_used": 10 }
}
```

## Response shape

The Tavily request above returns:

```json
{
  "provider": "tavily",
  "query": "open source AI gateway",
  "results": [
    {
      "title": "Result 1", "url": "https://example.com/articles/1", "display_url": "example.com/articles/1",
      "snippet": "A gateway that routes requests across providers.", "position": 1, "score": 0.92,
      "published_at": null, "favicon_url": null, "content": null,
      "metadata": { "author": null, "language": null, "source_type": null, "image_url": null },
      "citation": { "provider": "tavily", "retrieved_at": "2026-12-22T02:11:43.809Z", "rank": 1 },
      "provider_raw": null
    }
  ],
  "answer": null,
  "usage": { "queries_used": 1, "search_cost_usd": 0.008 },
  "metrics": { "response_time_ms": 23, "upstream_latency_ms": 23, "total_results_available": 1 },
  "errors": []
}
```

- `content` from a search API is `{ "format", "text", "length" }` when the provider returns the page's or post's text, else `null`.
- Chat models differ: `answer` is `{ "source", "text", "model" }`, `usage` adds `llm_tokens`, and `results` have an empty `metadata` and no `display_url`. Their `content` is a string from `antigravity/search` and `null` from the others.
- `total_results_available` is the provider's own total, the number of results it returned, or `null`.
