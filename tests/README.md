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

## Writing a test

- Use the root dependencies and import from `vite-plus/test`. Resolve paths relative to `import.meta.dirname`; the working directory is the repo root.
- `vite.config.ts` redirects `DATA_DIR`, `HOME`, `USERPROFILE` and `APPDATA` to temporary storage. Check network targets separately.
- In `unit/helpers/libSharedDb.js`, `createTempDataDir(prefix)` sets `DATA_DIR` and returns `tempDir` and `restore()`. For a database, `openIsolatedDb(prefix)` also resets the adapter cache and initializes the DB. Clean up with `restore()` or, for the DB, `close()`.
- `unit/helpers/fakeClock.js`: `settleUnderFakeClock(run, maxTimerMs)` advances fake time for pending timeouts with delays up to `maxTimerMs` (default 10,000 ms). Longer delays don't drive the clock.
- `unit/helpers/isolatedGitEnv.js`: in any test file that creates a git repo or runs code that calls `git`, call `isolateGitEnv()` once at the top level, after the imports. It removes every inherited `GIT_*` variable from that file's `process.env`, so `git` finds the repo from its working directory even when a git hook runs the tests, and turns off your global and system git config. Set `user.name` and `user.email` for commits in the test, or commit with `commitAll()` from `createScratchRepo()`, which passes its own.
- `unit/helpers/scratchRepo.js`: call `createScratchRepo()` inside a test for a temporary git repo that is deleted when the test finishes. It returns the repo's path as `cwd`, `write(path, body)`, `executable(path, body)` for a shell script, and `commitAll(message)`. The test file still calls `isolateGitEnv()`.
- The [local check](../REVIEW.md#4-tests-and-ci) and [PR CI](#flaky-tests) find the tests a change reaches through literal `import` paths. If a test loads a file with `require()` or runs it as a process, add that file to `setup/testedOutsideTheImportGraph.js`: a change to it then reaches every fast test.
- `unit/helpers/sourceFiles.js`: in a test directly under `unit/` that reads source files as text, declare them with `import.meta.glob`, so a change to one of them reaches the test. `sourceOf` returns the text of the one file that matches, and `sourceFiles` returns `{ file, source }` for each match:
  ```js
  const css = sourceOf(import.meta.glob("../../src/app/globals.css", { query: "?raw" }));
  ```
- `unread-files` in `.github/workflows/check.yml` lists the Markdown no test reads. If a test starts reading one of those files, even through `sourceFiles.js`, change the list so it no longer matches that file. Otherwise a change that breaks the test can pass as [flaky](#flaky-tests).

### Flaky tests

PR CI can pass with a failed fast test: one whose file has an open `flaky-test` issue, or one the change can't reach. The conventions explain:

- [Flaky tests](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#flaky-tests): what a failed test does to the check, what to read before you call it flaky, and how to bring a test file back.
- [When failures count](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#when-failures-count): which changes make every failure count.
- [Limits in a Vitest repo](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#limits-in-a-vitest-repo): which broken tests can pass as flaky.

### Slow tests

A fast test may take 2 s. The local check times each test over that again by itself, up to three times, and fails if it never passes within 2 s. PR CI doesn't apply the limit.

Make a test over the limit faster: use a fake clock instead of waiting, or a smaller fixture. If it has to be slow, [tag it](../CLAUDE.md#ci-tiers-and-test-tagging) `kind/slow` plus a `feature/*` tag; it then runs in the nightly instead of on PRs. A test reported as not passing when run alone usually depends on another test in its file: make it independent.
