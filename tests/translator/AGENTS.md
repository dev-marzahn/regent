# Translator tests

Before adding a format pair, read the engine guide on [registration](../../open-sse/AGENTS.md#conventions) and [translation pitfalls](../../open-sse/AGENTS.md#pitfalls). Run tests from the [repo root](../../CLAUDE.md#tests).

## Layout

| File | Covers |
|---|---|
| `provider-model-matrix.test.js` | Translation for each nonempty provider list: LLM and untyped models, or the whole list if neither exists. A separate check covers image stripping. |
| `request-translation-behaviour.test.js`, `response-stream-behaviour.test.js` | Request and streamed-response translation across format pairs. |
| `<provider or concern>-*.test.js` | One provider or concern. Test each model-specific `targetFormat` (e.g. `opencode-go`) and exercise custom wire protocols through their executors. |
| `real/` | [Live tests](#live-tests) against real providers or a running Regent. |
| `live-connections.test.js` | How the live tests read provider connections (`real/liveConnections.js`). |
| `live-chat-models.test.js` | How the live tests pick chat models from the registry (`real/chatModels.js`): never one marked as another kind, such as speech or image. |

## Live tests

Before you run one:

- Requests are real and use your quota. `all-formats` and `vision-capability-survey` send many per provider.
- `REAL_DATA_DIR` names a Regent [data folder](../../docs/ARCHITECTURE.md#persistence), the one that holds `db/data.sqlite`. Tests that use it only read it, and Regent can keep running. SQLite may leave `data.sqlite-wal` and `data.sqlite-shm` files beside the database.
- Tests that use `REAL_DATA_DIR` work on a temporary copy without refresh tokens, so they never rotate a token. An expired access token fails the test until Regent refreshes it.
- `antigravity-models` and `nvidia-thinking.e2e` send requests through a running Regent instead. It uses its own data folder and refreshes its own tokens.
- A pass doesn't prove that the provider answered. What a 401, 402, 403 or 429 does depends on the test:
  - Most tests log it as `[skip]` and pass. The two surveys list it under `skip-cred`.
  - Some pass without a log line: the `(max)` and non-streaming tests in `opencode-go-tool-session`, and the gateway tests (`9ROUTER: …`) in `deepseek-official-responses`.
  - `commandcode`, `opencode-zen-free-responses`, `nvidia-thinking.e2e`, the direct calls in `deepseek-official-responses` and some `opencode-go-*` tests fail. `antigravity-models` fails on a 401 if `AG_KEY` isn't set.

Run one file at a time from the repo root, because the files need different credentials:

```bash
RUN_REAL=1 REAL_DATA_DIR=/path/to/data-folder vp test run tests/translator/real/smoke-providers.real.test.js
RUN_REAL=1 REAL_DATA_DIR=/path/to/data-folder REAL_PROVIDERS=gemini,kiro vp test run tests/translator/real/all-formats.real.test.js
```

| File in `real/` | Needs |
|---|---|
| `smoke-providers`, `all-formats`, `thinking`, `file-base64-survey`, `vision-capability-survey` | `REAL_DATA_DIR`. They target every provider with an active connection, or only those in `REAL_PROVIDERS`. |
| `provider-cases` | The same, for `gemini`, `kiro`, `ollama`, `codex` and `antigravity` only. |
| `commandcode`, `opencode-go-*` | `REAL_DATA_DIR` with an active `commandcode` or `opencode-go` connection. |
| `opencode-zen-free-responses` | `OPENCODE_ZEN_KEY`, or `REAL_DATA_DIR` with an active `opencode-zen` connection. |
| `deepseek-official-responses` | `DS_KEY`, a DeepSeek API key. |
| `antigravity-models` | A running Regent at `AG_URL` (default `http://localhost:20128/v1`) with an Antigravity connection, and its API key in `AG_KEY` if it requires one. |
| `nvidia-thinking.e2e` | `RUN_E2E=1` instead of `RUN_REAL=1`, a running Regent on `NV_E2E_PORT` (default 20127) with an NVIDIA connection, and its API key in `NV_E2E_KEY`. Without the key, the tests pass and send nothing. |

- **Providers without a built-in chat model:** tests that target every connected provider pick chat models from the built-in registry. A provider with none there gets no request. That covers a custom OpenAI-compatible node, a built-in provider that lists no models (`azure`, for example), and one that lists only other kinds such as speech, image or embedding models (`openrouter`, for example). `smoke-providers` passes without a log line, `all-formats` and `thinking` log a `[skip]`, and the surveys create no test for it. `thinking` needs a reasoning model.
- **Encryption key:** if the folder has no `credentials.key`, set `CREDENTIALS_KEY` to the key that Regent uses.
- **Proxy:** a connection's own proxy or proxy pool applies. Regent's global outbound proxy setting doesn't: set `HTTPS_PROXY` for the run.
- **Leftovers:** each file deletes its temporary copy when it ends. An interrupted run can leave a `regent-live-*` folder in the system temp directory, with credentials encrypted under a key that was only in memory. An empty one can stay behind when `REAL_PROVIDERS` names a provider without an active connection, which fails the run, or when every test in the file skips.

## Known bugs: `it.fails`

In `known-translation-bugs.test.js`, reproduce a confirmed bug with real input and assert the correct behaviour using `it.fails`. Once the assertion succeeds, Vitest reports a failure. Switch to `it` and move the case to the matching behaviour test.
