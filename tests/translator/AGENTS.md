# Translator tests

Before adding a format pair, read the engine guide on [registration](../../open-sse/AGENTS.md#conventions) and [translation pitfalls](../../open-sse/AGENTS.md#pitfalls). Run tests from the [repo root](../../CLAUDE.md#tests).

## Layout

| File | Covers |
|---|---|
| `provider-model-matrix.test.js` | Translation for each nonempty provider list: LLM and untyped models, or the whole list if neither exists. A separate check covers image stripping. |
| `request-translation-behaviour.test.js`, `response-stream-behaviour.test.js` | Request and streamed-response translation across format pairs. |
| `<provider or concern>-*.test.js` | One provider or concern. Test each model-specific `targetFormat` (e.g. `opencode-go`) and exercise custom wire protocols through their executors. |
| `real/` | Live upstream or server tests. `commandcode.real.test.js` reads the API key from `~/.commandcode/auth.json`. |

## Known bugs: `it.fails`

In `known-translation-bugs.test.js`, reproduce a confirmed bug with real input and assert the correct behaviour using `it.fails`. Once the assertion succeeds, Vitest reports a failure. Switch to `it` and move the case to the matching behaviour test.
