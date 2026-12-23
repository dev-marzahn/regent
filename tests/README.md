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
- `unit/helpers/isolatedGitEnv.js`: in any test file that creates a git repo or runs code that calls `git`, call `isolateGitEnv()` once at the top level, after the imports. It removes every inherited `GIT_*` variable from that file's `process.env`, so `git` finds the repo from its working directory even when a git hook runs the tests, and turns off your global and system git config. Set `user.name` and `user.email` for commits in the test.
- The [local check](../REVIEW.md#4-tests-and-ci) finds the tests a change reaches through literal `import` paths. If a test loads a file with `require()` or runs it as a process, add that file to `setup/testedOutsideTheImportGraph.js`: a change to it then runs every fast test.

### Slow tests

A fast test may take 2 s. The local check times each test over that again by itself, up to three times, and fails if it never passes within 2 s. PR CI doesn't apply the limit.

Make a test over the limit faster: use a fake clock instead of waiting, or a smaller fixture. If it has to be slow, [tag it](../CLAUDE.md#ci-tiers-and-test-tagging) `kind/slow` plus a `feature/*` tag; it then runs in the nightly instead of on PRs. A test reported as not passing when run alone usually depends on another test in its file: make it independent.
