# Tests

See [test commands](../CLAUDE.md#tests) and [tiers and tagging](../CLAUDE.md#ci-tiers-and-test-tagging).

## Layout

- `unit/`: group `*.test.js` files by module or behaviour. Import from `src/` via `@/…` and from `open-sse/` by relative path.
- `translator/`: [format translation tests](translator/AGENTS.md), including [live tests](translator/AGENTS.md#live-tests) that call real providers.
- `__baseline__/`: after changing the provider registry or alias logic, compare providers, aliases and OAuth URLs with their snapshots from the repo root:
  ```bash
  node tests/__baseline__/verify-providers.mjs
  node tests/__baseline__/verify-alias.mjs
  node tests/__baseline__/verify-oauth-urls.mjs
  ```

## Opt-in tests

The live and e2e tests skip unless you set their environment variable, and the nightly leaves them out. Run one file at a time from the repo root. For the files in `translator/real/`, see [Live tests](translator/AGENTS.md#live-tests). The others are in `unit/`:

```bash
RUN_REAL=1 vp test run tests/unit/mimo-free.live.test.js
RUN_REAL=1 vp test run tests/unit/pxpipe-pin.live.test.js
WREQ_LIVE_PROXY_TESTS=1 vp test run tests/unit/opencode-wreq-proxy.live.test.js
```

| File in `unit/` | Needs |
|---|---|
| `mimo-free.live` | Access to `api.xiaomimimo.com`, without an account or key. |
| `pxpipe-pin.live` | `npm`, `tar` and access to `registry.npmjs.org`. |
| `opencode-wreq-proxy.live` | Tor's SOCKS5 proxy on `127.0.0.1:9050`, access to `check.torproject.org` and the optional dependency `wreq-js`. |

## Browser smoke

`bun run smoke` builds the app into `.next-smoke/` and starts it with demo data in a temporary data folder. In [Chromium](../CLAUDE.md#commands), it opens the dashboard and customer pages and the states in `scripts/ui-smoke/states.json`, such as an open dialog or menu:

| Viewport | Size | Checks |
|---|---|---|
| `mobile` | 375x812, an emulated phone | all |
| `tablet` | 800x1280, the phone page made wider | `tap-overlap`, and `state` if a state closes |
| `desktop` | 1440x900 | all but `tap` |

It uses the light theme, and opens a few pages again in dark at 1440. A state's `viewports` limits it to the ones listed; `tablet` also needs `mobile`. In a state with a `selector`, `tap`, `tap-overlap` and `axe` check only what is inside that element.

| Check | Reports |
|---|---|
| `overflow` | a page or state that scrolls sideways, content that sticks out of a state, or a page that scrolls past the app frame |
| `console`, `http` | console errors and uncaught exceptions; failed requests to Regent |
| `tap` | an enabled control with a tap area under 40x40 px, except a link in running text |
| `tap-overlap` | [two controls whose tap areas overlap](../docs/DESIGN.md#control-sizes) |
| `axe` | serious and critical accessibility violations |
| `load`, `state` | a page that doesn't open; a state whose step fails or `selector` isn't found |

```bash
bun run smoke --routes /dashboard/usage   # one page
bun run smoke --states combos-new         # one state
```

Separate several pages or states with commas. An unknown state name is ignored, and the run can still pass: check the number of states it prints. `--dev` skips the build. The report and screenshots go to `ui-smoke/`, with a screenshot at 800 only if something was found there.

## Writing a test

- Use the root dependencies and import from `vite-plus/test`. Resolve paths relative to `import.meta.dirname`; the working directory is the repo root.
- Await or return every promise in a test, including the one from `fc.assert`, which returns a promise even for a synchronous property. Otherwise the test can pass although the promise rejects. Lint fails on a dropped promise, also with `void` in front of it or inside a callback such as `forEach`'s.
- `vite.config.ts` redirects `DATA_DIR`, `HOME`, `USERPROFILE` and `APPDATA` to temporary storage. Check network targets separately.
- In `unit/helpers/libSharedDb.js`, `createTempDataDir(prefix)` sets `DATA_DIR` and returns `tempDir` and `restore()`. For a database, `openIsolatedDb(prefix)` also resets the adapter cache and initializes the DB. Clean up with `restore()` or, for the DB, `close()`.
- `unit/helpers/fakeClock.js`: `settleUnderFakeClock(run, maxTimerMs)` advances fake time for pending timeouts with delays up to `maxTimerMs` (default 10,000 ms). Longer delays don't drive the clock.
- `unit/helpers/isolatedGitEnv.js`: in any test file that creates a git repo or runs code that calls `git`, call `isolateGitEnv()` once at the top level, after the imports. It removes every inherited `GIT_*` variable from that file's `process.env`, so `git` finds the repo from its working directory even when a git hook runs the tests, and turns off your global and system git config. Set `user.name` and `user.email` for commits in the test, or commit with `commitAll()` or `git()` from `createScratchRepo()`, which pass their own.
- `unit/helpers/scratchRepo.js`: call `createScratchRepo()` inside a test for a temporary git repo that is deleted when the test finishes. It returns the repo's path as `cwd`, `git(...args)` to run a git command in it, `write(path, body)`, `executable(path, body)` for a shell script, and `commitAll(message)`. The test file still calls `isolateGitEnv()`.
- The [local check](../REVIEW.md#4-tests-and-ci) and [PR CI](#flaky-tests) find the tests a change reaches through literal `import` paths. If a test loads a file with `require()` or runs it as a process, add that file to `setup/testedOutsideTheImportGraph.js`: a change to it then reaches every fast test.
- `unit/helpers/sourceFiles.js`: in a test directly under `unit/` that reads source files as text, declare them with `import.meta.glob`, so a change to one of them reaches the test. `sourceOf` returns the text of the one file that matches, and `sourceFiles` returns `{ file, source }` for each match:
  ```js
  const css = sourceOf(import.meta.glob("../../src/app/globals.css", { query: "?raw" }));
  ```
- Each test file runs in a worker process of its own, except the files listed in `setup/testsSharingAWorker.js`. Those share workers, which saves the start of one for each file, but globals, environment variables and the state of imported modules carry over to the next file. Only list a file that leaves all of these as it found them: no mocked or reset modules, no fake clock, no replaced global such as `Date.now`, no database, and no call that changes an imported module, such as `setCatalogSource()`. If a listed file starts to do one of these, take it off the list. After adding a file, run the list in one worker in several random orders:
  ```bash
  for seed in 1 2 3; do
    vp test run --project fast-shared-worker --maxWorkers=1 --sequence.shuffle.files --sequence.shuffle.tests --sequence.seed=$seed || break
  done
  ```
- The coverage of changed lines counts only fast tests. If a [tagged](../CLAUDE.md#ci-tiers-and-test-tagging) test is the only one that runs your changed lines, add a fast one for them.
- PR CI prints a test's console output only if the test fails.
- `unread-files` in `.github/workflows/check.yml` lists the Markdown no test reads. If a test starts reading one of those files, even through `sourceFiles.js`, change the list so it no longer matches that file. Otherwise a change that breaks the test can pass as [flaky](#flaky-tests).

### Flaky tests

PR CI can pass with a failed fast test: one whose file has an open `flaky-test` issue, or one the change can't reach. The conventions explain:

- [Flaky tests](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#flaky-tests): what a failed test does to the check, what to read before you call it flaky, and how to bring a test file back.
- [When failures count](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#when-failures-count): which changes make every failure count.
- [Limits in a Vitest repo](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#limits-in-a-vitest-repo): which broken tests can pass as flaky.

In the nightly, every failed fast test counts, also one whose file has an open `flaky-test` issue: the nightly publishes nothing. If the test is flaky, open the run and choose **Re-run failed jobs** ([only on the newest run](../CLAUDE.md#ci-tiers-and-test-tagging)) to test the same commit again, or fix the test and start a new nightly.

### Slow tests

A fast test may take 2 s. The local check times each test over that again by itself, up to three times, and fails if it never passes within 2 s. PR CI doesn't apply the limit.

Make a test over the limit faster: use a fake clock instead of waiting, or a smaller fixture. If it has to be slow, [tag it](../CLAUDE.md#ci-tiers-and-test-tagging) `kind/slow` plus a `feature/*` tag; it then runs in the nightly's heavy tests instead of on PRs. A test reported as not passing when run alone usually depends on another test in its file: make it independent.
