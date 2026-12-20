# Request pipelines

A request pipeline rewrites the text of a chat request before Regent routes it, for example to drop a scratchpad block a client re-sends every turn. Open **Request Pipelines** in the dashboard to create a named pipeline, add steps, order them with **Move up** and **Move down**, try a sample request under preview, and **Save**. Saved changes apply to the next request.

## Which pipelines run

A request runs, in this order and each at most once:

1. the pipelines attached to its API key;
2. the pipelines attached to the combo it requests;
3. the pipeline named in its `X-Regent-Pipeline` header.

Attach a pipeline with **Attach to key or combo**. The header only adds a pipeline; it cannot skip an attached one. The header's value is trimmed and matched to pipeline names case-sensitively. A header that names no pipeline, or is empty, gets HTTP 400 and nothing is sent upstream. The header is kept out of the headers forwarded to providers. Clients may send the header as `X-9Router-Pipeline` instead.

## Steps

| Step | Removes |
|---|---|
| Remove a tag | `<tag>…</tag>` blocks with the given **Tag name** |
| Remove between markers | the **Start marker**, the **End marker** and the text between them. Each whitespace run in a configured marker matches 0–8 whitespace characters. |
| Remove a collapsible section | a `<details>` block whose `<summary>` contains the given title |
| Redact secrets | `[redacted]` replaces matches for [fixed patterns](src/lib/request-pipelines/config.js) starting with `sk-`, `AKIA`, `gh[pousr]_` or `eyJ`. Other secrets, including `github_pat_` tokens, can pass through without warning. |
| Custom regex | whatever the regex matches, replaced with **Replace with** |

- **Find**, on a custom regex: a JavaScript pattern, bare or `/pattern/flags` with any of `gimsu`. Matching is always global. Use `[\s\S]` or the `s` flag to match across lines.
- **Replace with**: empty removes the match. JavaScript replacement tokens work, including `$1` and `$<name>`.
- **Keep the latest**: how many of the last matches to leave in place, counted across the whole request. `0` replaces every match, `1` keeps the last one. With fewer matches than this number, nothing changes. Redact secrets always replaces every match.
- Tag and marker steps match at most 50,000 UTF-16 code units between delimiters. **Also remove when the end is missing** accepts the end of the string as a closing delimiter within that limit. A longer unclosed block stays intact.
- A step that is switched off is skipped.

For example, create `agentic` with one **Remove a tag** step, **Tag name** `internal_states` and **Keep the latest** `1`. Send `X-Regent-Pipeline: agentic` with a chat request. Given `<internal_states>old</internal_states> Continue <internal_states>latest</internal_states>`, the provider sees ` Continue <internal_states>latest</internal_states>`.

## What a step sees

Steps run top to bottom on the previous step's output before combo fallback and provider translation. They scan system text before the conversation, including message content, Responses input and text tool results. Each string at this stage is a separate match target. Use tag steps for flat blocks, not nested XML.

Gemini chat (`generateContent` and `streamGenerateContent`) converts to OpenAI format first. System parts join with newlines, so a block can span those parts. Native Gemini speech synthesis, embeddings and transcription bypass chat pipelines.

Usage request details start from the processed body. The raw client file log can contain the input to the chat handler before redaction, which for Gemini chat is the converted request.

## Limits and failures

Pipelines run in an isolated worker with a one-second deadline that includes the worker's startup. A failure or timeout gets HTTP 400 and nothing is sent upstream. A pipeline that does not validate cannot be saved: up to 50 pipelines of 1 to 50 steps, names of 1 to 64 letters, digits, `_` or `-`. Preview runs the same steps without saving or contacting a provider.
