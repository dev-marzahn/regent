# Tests

See [test commands](../CLAUDE.md#tests) and [tiers and tagging](../CLAUDE.md#ci-tiers-and-test-tagging).

## Layout

- `unit/`: group `*.test.js` files by module or behaviour. Import from `src/` via `@/…` and from `open-sse/` by relative path.
- `translator/`: [format translation tests](translator/AGENTS.md).
- `__baseline__/`: after changing the provider registry or alias logic, compare providers, aliases and OAuth URLs with their snapshots from the repo root:
  ```bash
  node tests/__baseline__/verify-providers.mjs
  node tests/__baseline__/verify-alias.mjs
  node tests/__baseline__/verify-oauth-urls.mjs
  ```

## Writing a test

- Use the root dependencies and import from `vite-plus/test`. Resolve paths relative to `import.meta.dirname`; the working directory is the repo root.
- `vite.config.ts` redirects `DATA_DIR`, `HOME`, `USERPROFILE` and `APPDATA` to temporary storage. Check network targets separately: `translator/real/nvidia-thinking.e2e.test.js` defaults to port 20127 with `RUN_E2E=1`.
- In `unit/helpers/libSharedDb.js`, `createTempDataDir(prefix)` sets `DATA_DIR` and returns `tempDir` and `restore()`. For a database, `openIsolatedDb(prefix)` also resets the adapter cache and initializes the DB. Clean up with `restore()` or, for the DB, `close()`.
- `unit/helpers/fakeClock.js`: `settleUnderFakeClock(run, maxTimerMs)` advances fake time for pending timeouts with delays up to `maxTimerMs` (default 10,000 ms). Longer delays don't drive the clock.
