# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Elizabeth's Proxy (internal/machine name `regent`; package `regent-app`) — a local AI routing gateway + Next.js dashboard. It exposes one OpenAI-compatible endpoint (`/v1/*`) and routes traffic across [upstream providers](open-sse/providers/registry/) with format translation, model-combo fallback, multi-account fallback, OAuth/API-key credential management, token refresh, and quota/usage tracking.

Packages:
- The **dashboard + gateway** (root `package.json`, `regent-app`) — the Next.js server that does the actual routing.
- The **CLI launcher** (`cli/`, package/command `regent`) — a separate package that installs/starts the server and manages the tray. It has its own `package.json`, version, and build.

The code lives in `src/` (Next.js app + dashboard/compat APIs), `open-sse/` (the provider-agnostic routing/translation engine), `cli/` (the launcher package), and `tests/`.

## Commands

Dashboard/gateway (repo root): if `.env` is absent, copy `.env.example` to `.env`. Before building or starting the server, replace both placeholders: use a long random `JWT_SECRET` and a separate, unique `INITIAL_PASSWORD`.
```bash
bun install                                                          # or `vp install` (picks bun)
export PORT=20127 BASE_URL=http://localhost:20127 NEXT_PUBLIC_BASE_URL=http://localhost:20127
bun run dev:webpack
bun run build && bun run start
```
- **Package manager is Bun** (`packageManager` in `package.json`, lockfile `bun.lock`), for installs only: `bun run <script>` still executes Next/tsc/vitest on Node. The `dev:bun` / `build:bun` / `start:bun` scripts are the separate, optional Bun *runtime* variants.
- Install scripts run only for `trustedDependencies` in `package.json` (currently just `better-sqlite3`). Add a package there only if it can't work without its script, and say why in the PR.
- After an upstream 9router sync (upstream is on npm), don't merge their `package-lock.json`: take the merged `package.json`, run `bun install`, and commit the regenerated `bun.lock`.
- In a checkout, `dev`, `dev:webpack` and `start` specify port **20127**. Docker defaults to **20128** (dashboard at `/dashboard`, API at `/v1`). For review, use the [isolated setup](REVIEW.md#setup) instead.
- Toolchain is **Vite+** (`vp`, global install; it manages Node — pinned in `.node-version`). Config lives in `vite.config.ts` (`test`, `lint`, `fmt` blocks). Next.js still owns dev/build (`bun run dev` / `bun run build`), not `vp dev`/`vp build`.
- `vp check` = format + lint (Oxlint, type-aware via tsgolint) + type-check. Pre-existing React Compiler lint errors in upstream pages make it exit non-zero; judge your change by not adding new ones (`vp lint <paths>`).
- Formatting (`vp fmt`) is scoped by an allow-list in `vite.config.ts` `fmt.ignorePatterns` to fork-owned files only, so upstream files keep their style and merges stay clean. Add new fork-owned files/dirs there.
- Run `bun install --frozen-lockfile` before the first typecheck, lint or test in a fresh checkout. If `vp` is not on `PATH`, use `bunx vp …` or the `bun run` scripts. Chromium for browser scripts: `bunx playwright@1.63.0 install chromium`.

### PRs
- UI changes need screenshots of demo data (the repo is public): `scripts/pr-shots.mjs` (usage in its header; `--shots` for dialogs and other states), published with `scripts/pr-shots-publish.mjs --pr <n>`.

CLI package (`cli/`):
```bash
npm run cli:pack       # build + npm pack from root
cd cli && npm install --include=dev --no-package-lock && npm run dev
```

Tests (Vitest 5 via Vite+, files in `tests/`; config is the `test` block of the root `vite.config.ts`):
```bash
bun install                                      # root deps (tests import from src/ and open-sse/)
bun run test:fast                                # PR fast tier (--tagsFilter '!kind/*')
bun run test:heavy                               # all heavy Vitest tests (--tagsFilter 'kind/*'); kind/live skips without RUN_REAL=1 / its env flag + credentials
vp test run --tagsFilter 'kind/e2e'              # narrow heavy tests by kind or feature (e.g. 'feature/rtk', 'kind/live && feature/providers')
bun run test                                     # all Vitest tests (fast + heavy)
vp test run tests/unit/capabilities-behaviour.test.js      # single file
bun run coverage                                 # fast tier with coverage
bun run smoke --changed origin/master            # browser UI smoke for affected routes (full suite: bun run smoke)
```
> Test runs are isolated from your real data: `vite.config.ts` points `DATA_DIR`, `HOME`, `USERPROFILE` and `APPDATA` at a fresh temp dir per run, so nothing reaches `~/.regent`.
> `tests/package.json` only exists for `"type": "module"`; it has no deps of its own. Tests run with the repo root as cwd — resolve file paths with `import.meta.dirname`, not `path.resolve("../…")`.
>
> **The suite is expected to be all-green on a plain checkout.** `tests/__baseline__/known-fails.txt` (one `file :: full name` per line) lists tests allowed to fail; keep it empty, and if a red test truly can't be fixed in your change, add it with a reason in the PR. (`tests/__baseline__/verify-no-regression.mjs` assumes Docker `/app/` paths and misreports locally.)
- Regression baselines: `tests/__baseline__/verify-*.mjs` compare against committed snapshots (providers, aliases, OAuth URLs). Run these after touching provider registry / alias logic.

### CI tiers and test tagging
- **PR** (`.github/workflows/pr.yml`, required check `Typecheck, lint, test`): runs the fast tier without browser, Docker or live provider tests. See [Tests and CI](REVIEW.md#4-tests-and-ci) for the gates, coverage rules and local commands.
- **PR size** (`.github/workflows/size.yml`): on PRs to `master`, `size` fails above 1,500 additions plus deletions unless the PR has the `oversize` label. The [shared counter](https://github.com/dev-marzahn/conventions/blob/100.1.0/.github/pr-size/count.sh) skips test paths, lockfiles, goldens, snapshots, `generated/` directories and files marked `linguist-generated`. Regent also excludes the generated `open-sse/providers/registry/index.js`.
- **Canary** (`.github/workflows/canary.yml`): each push to `master` queues a build of `ghcr.io/dev-marzahn/regent:canary` via `docker-image.yml`. After the push to GHCR, the workflow moves the `canary` git tag and replaces the GitHub prerelease. The image version is `<last stable>+<commits since>.<short sha>`.
- **Nightly** (`.github/workflows/nightly.yml`): scheduled daily at `03:00 UTC` (`0 3 * * *`) and manually dispatchable on `master` (`gh workflow run nightly.yml --ref master`; refuses non-master refs). `scripts/ci/nightly-check.mjs` skips the heavy suites when `master` still matches the remote `nightly` git tag. When `master` moved, it runs `heavy-tests` (`bun run test:heavy`; `kind/live` tests are selected and skipped because no CI tier sets `RUN_REAL`, `REAL_PROVIDERS`, or `WREQ_LIVE_PROXY_TESTS`) and `ui-smoke` (`.github/workflows/ui-smoke.yml`, running `bun run smoke --out ui-smoke` in Chromium). When both suites pass, `image` retags the matching `regent:canary` digest as `ghcr.io/dev-marzahn/regent:nightly` (when present), then `publish` force-moves the `nightly` git tag to the tested commit and replaces the `nightly` GitHub prerelease. When red, `failure-summary` (`scripts/ci/nightly-summary.mjs`) lists the failing Vitest tests and UI smoke findings in the workflow run's GitHub Actions step summary.
- **Prerelease titles:** `Canary <version>` and `Nightly <version>` use the image version without the short SHA (e.g. `Canary 102.11.0+5`).
- **Retrying a failed canary or nightly publish:** rerun all jobs. Publication requires image notes from the same attempt, and the image job refuses commits behind the channel tag.
- **Release** (`.github/workflows/docker-publish.yml`): triggered by pushing a `v*` tag (or `workflow_dispatch` with `release_tag`). Promotes a commit on `master` that already has a green `nightly.yml` run (`scripts/ci/release-nightly-gate.mjs`); it does not run a new test suite.
- **Tagging a heavy test:** untagged tests run in the PR fast tier (`!kind/*`). Tag every heavy test in its `describe(...)` or `it(...)` options with one `kind/*` tag and one `feature/*` tag — e.g. `describe("...", { tags: ["kind/e2e", "feature/rtk"] }, () => { ... })`. Never tag by release. `vite.config.ts` sets `strictTags: true`, so every tag must be registered in `test.tags`:
  - **Kinds:** `kind/docker` (Docker / Docker Compose), `kind/e2e` (live running server), `kind/live` (real external networks or upstream providers; no CI tier runs these — run locally only with `RUN_REAL=1` or their own env flag and credentials), `kind/slow` (>5s per file or spawning git/npm repeatedly), `kind/ui` (heavy UI / browser-driven), `kind/screenshot` (screenshot capture / visual regression).
  - **Features:** `feature/docker`, `feature/providers`, `feature/proxy`, `feature/pxpipe`, `feature/release`, `feature/rtk`, `feature/translator` (add new `feature/<area>` entries to `vite.config.ts` `test.tags` when needed).

## Architecture

Two authoritative docs already exist — read them before working in these areas rather than re-deriving:
- `docs/ARCHITECTURE.md` — full system: request lifecycle, combo/account fallback, OAuth + token refresh, data model.
- `open-sse/AGENTS.md` — the routing/translation engine's own conventions and "how to add a provider/executor/translator". **Read this before editing anything under `open-sse/`.**

### Request flow (the thing to understand first)
`src/app/api/v1/*` route (Next rewrite maps `/v1/*` → `/api/v1/*` in `next.config.mjs`)
→ `src/sse/handlers/chat.js` (parse, combo expansion, account-selection loop)
→ `open-sse/handlers/chatCore.js` (detect source format, translate request, dispatch to executor, retry/refresh, stream setup)
→ `open-sse/executors/*` (per-provider upstream call; `default.js` handles any OpenAI-compatible provider)
→ `open-sse/translator/*` (client format ↔ provider format)
→ SSE back to client.

`src/sse/` is the app-side entry glue; `open-sse/` is the provider-agnostic engine (also usable standalone). Cross that boundary consciously.

### Translator engine (`open-sse/translator/`)
- Pivots through **OpenAI as the intermediate format**. A translator registered on an exact `source:target` pair (e.g. `claude:kiro`) runs as a **direct route**, skipping the lossy double-hop. Prefer a direct route for fragile pairs (thinking blocks, tool ids, non-base64 images, `is_error`).
- Translators **self-register** via `register(from, to, reqFn, resFn)` as an import side effect — a new translator file MUST be imported in `open-sse/translator/index.js` or it never runs.
- Never hardcode role/block/model strings — use `open-sse/translator/schema/` and `open-sse/config/` constants. Config-driven and DRY is enforced by convention here.

### Provider registry (`open-sse/providers/registry/*`)
- One file per provider. `providers/registry/index.js` is an **auto-generated** static import list — regenerate it with `bun run registry:index` (keeps the order and hidden providers, appends new files; `--check` fails when it is stale), don't hand-edit.
- Add a provider: copy `providers/REGISTRY_TEMPLATE.js`, add models to `config/providerModels.js`. Only add an executor for non-OpenAI-compatible upstreams.

### Persistence — IMPORTANT (ARCHITECTURE.md is stale here)
`src/lib/db/driver.js` selects a SQLite adapter by runtime. Bun tries `bun:sqlite` then `sql.js`. Node tries the optional `better-sqlite3` (skipped on Node ≥24), `node:sqlite` (available from Node 22.5) then `sql.js`. Initialization throws if all attempts fail.
- `src/lib/localDb.js` is a **backward-compat shim** re-exporting `src/lib/db/index.js`. New code should import from `@/lib/db/index.js`; per-entity logic lives in `src/lib/db/repos/*`. Schema/migrations in `src/lib/db/migrations/`.
- DB file location resolves via `src/lib/db/paths.js` (`DATA_DIR`, else `~/.regent/`; the default comes from `src/lib/appDir.cjs`, which moves a pre-rename `~/.9router` over once).

### RTK token saver (`open-sse/rtk/`)
Pre-translate hooks that compress `tool_result` content in-place to cut tokens. **Fail-open**: any error returns null and leaves the body untouched — never throw out of them. Skips `is_error`/`status:"error"` results to preserve traces.

## Conventions & gotchas

- **Naming.** Display name is "Elizabeth's Proxy"; machine names (data dir, CLI command, package, headers, keys written into tool configs, User-Agents) use `regent`. Read legacy `9router` names for compatibility (data-dir migration, `X-9Router-*` headers, `9router` provider keys in tool configs, autostart entries) but never write them. Preserve the MITM root CA name and password salt (renaming breaks trusted certs/stored secrets), the SAML issuer default `urn:9router:sp`, and `NINE_ROUTER_*` env vars.

- JavaScript (ESM) everywhere except the redesigned UI: **new UI code is TypeScript** in `src/ui/` (design system + app frame) following `docs/DESIGN.md`. Backend, `open-sse/`, and not-yet-migrated pages stay JS. `@/*` → `src/*` (`tsconfig.json`, `allowJs`). Use `typescript@7` (tsgo). Typecheck with `bun run typecheck`; `next build` also type-checks, including Next's route-export rules (route files may only export handlers/config).
- UI redesign: the fork is rewriting the dashboard UI (diverges from upstream UI on purpose). Build pages from `src/ui` components and tokens; don't hard-code colors.
- `custom-server.js` wraps the Next standalone server to derive client IP from the TCP socket and strip attacker-controlled `X-Forwarded-For` — trusting forwarding headers only from a loopback reverse proxy. Preserve this when touching request/IP/rate-limit code.
- Security-sensitive env: `JWT_SECRET` (session cookie), `INITIAL_PASSWORD` (default `123456` — must override), `MACHINE_ID_SALT`. Full env contract in `.env.example` and ARCHITECTURE.md's env matrix.
- Binary/protobuf upstreams (kiro EventStream, cursor protobuf, commandcode NDJSON) don't round-trip through OpenAI — they're handled inside their own executor, not the translator.
- **Security first**: authentication, credential/token storage and leaks, header manipulation (`X-Forwarded-For`) and SSRF come before functional logic in every change, and every PR carries a security note.
- Versioning: [epoch semver](https://antfu.me/posts/epoch-semver), `{epoch*100+major}.minor.patch`, starting at 100.0.0. Releases come only from `master` (no support branches or backports). Root and `cli/` share a version (`docker-publish.yml` checks both against the `vX.Y.Z` tag). An upstream sync is a minor bump (major if it breaks things); update `forkedFrom` in `package.json` (9router version + commit) when syncing. Fetch `decolua` with `--no-tags` so upstream `v0.5.x` tags don't mix with ours. Changes are logged in `CHANGELOG.md`. `dev-marzahn/conventions` publishes both rolling prereleases with git-cliff notes since the previous publish on that channel and since the last stable tag. `renovate.json` configures Renovate to update only the conventions workflow refs, grouping them in one PR per conventions release. **Release order** (merge → green nightly → tag):
  1. Prepare the release commit on `master` (`vp run release <x.y.z>` bumps root + `cli/package.json`, prepends the `git-cliff` entry from `cliff.toml`, and commits `chore(release): v<x.y.z>` without tagging), push that commit on a release branch, and merge the release PR into `master`.
  2. Wait for that commit's green `nightly.yml` run, or dispatch it by hand (`gh workflow run nightly.yml --ref master`).
  3. Verify `origin/master:package.json` carries `<x.y.z>`, then tag `origin/master` and push the tag on its own (`git tag -a v<x.y.z> -m v<x.y.z> origin/master && git push origin v<x.y.z>`). `docker-publish.yml` verifies that the commit is on `master` with a green nightly, validates both `package.json` versions, builds and publishes the Docker image, and calls `release-notes.yml` to write the stable GitHub release notes with git-cliff and `cliff.toml`.
  4. Only after that workflow run has finished (a re-run overwrites the body, so append again after one), append an `## Upgrade notes` section to the GitHub release (`gh release edit v<x.y.z> --notes-file <file>` with the generated notes plus the section): the manual steps an operator must take, or "none". `docs/UPDATES.md` ("Upgrading") sends operators there.
  Name upstream sync merges `chore(sync): 9router <version>`. Do not title other commits `chore(release)`: the changelog tools skip that prefix (use `ci(release)`). Commit style is Conventional Commits (`fix(translator): …`, `feat(...)`).
