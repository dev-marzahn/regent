# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

## What this is

Elizabeth's Proxy (internal/machine name `regent`; package `regent-app`) — a local AI routing gateway + Next.js dashboard. It exposes one OpenAI-compatible endpoint (`/v1/*`) and routes traffic across [upstream providers](open-sse/providers/registry/) with format translation, model-combo fallback, multi-account fallback, OAuth/API-key credential management, token refresh, and quota/usage tracking.

Packages:
- The **dashboard + gateway** (root `package.json`, `regent-app`) — the Next.js server that does the actual routing.
- The **CLI launcher** (`cli/`, package/command `regent`) — a separate package that installs/starts the server and manages the tray. It has its own `package.json` and build.

The code lives in `src/` (Next.js app + dashboard/compat APIs), `open-sse/` (the provider-agnostic routing/translation engine), `kotlin/` (the [Kotlin library](kotlin/README.md) the engine calls), `cli/` (the launcher package), and `tests/`.

## Commands

Dashboard/gateway (repo root): before building or starting the server, follow the [From source](README.md#other-ways-to-run) instructions for the tools to install (a JDK included) and for `.env`. Copy `.env.example` only if `.env` is absent.
```bash
bun install                                                          # or `vp install` (picks bun)
export PORT=20127 BASE_URL=http://localhost:20127 NEXT_PUBLIC_BASE_URL=http://localhost:20127
bun run dev:webpack
bun run build && bun run start
```
- **Package manager is Bun** (`packageManager` in `package.json`, lockfile `bun.lock`), for installs only: `bun run <script>` still executes Next/tsc/vitest on Node. The `dev:bun` / `build:bun` / `start:bun` scripts are the separate, optional Bun *runtime* variants.
- **Kotlin library:** the request path imports it, so the app and every test that loads that path fail without it. The `package.json` scripts that need it (`dev`, `build`, `typecheck`, `test`, `test:fast`, `test:heavy`, `coverage`, `smoke`, `readme:shots`, `check`, `check:changed` and the webpack and Bun variants) build it first unless they can [reuse a build](kotlin/README.md#build). Commands that skip those scripts don't: run `bun run kotlin:build` before a bare `vp test run` or `vp check`, `node scripts/pr-shots.mjs` or `bunx next dev` in a fresh checkout and after `kotlin/` changes.
- Install scripts run only for `trustedDependencies` in `package.json`. Add a package there only if it can't work without its script, and say why in the PR.
- After an upstream 9router sync (upstream uses npm), don't merge their `package-lock.json`: take the merged `package.json`, run `bun install`, and commit the regenerated `bun.lock`.
- In a checkout, `dev`, `dev:webpack` and `start` default to port **20127**. On macOS and Linux, the data directory can fall back to your real `~/.regent`. For review, use the [isolated setup](REVIEW.md#setup) instead. Docker: [DOCKER.md](DOCKER.md).
- Toolchain is **Vite+** (`vp`, global install; it manages Node — pinned in `.node-version`). Config lives in `vite.config.ts` (`test`, `lint`, `fmt` blocks). Next.js owns dev/build (`bun run dev` / `bun run build`), not `vp dev`/`vp build`.
- `vp check` = format + lint (Oxlint, type-aware via tsgolint) + type-check. On the whole repo it stops at existing formatting errors, and `vp lint` exits non-zero on existing React Compiler errors in upstream pages; judge your change by not adding new ones (`vp fmt --check <paths>`, `vp lint <paths>`).
- Formatting (`vp fmt`) is scoped by the allow-list in `fmt-ignore-patterns.json` to fork-owned files only, so upstream files keep their style and merges stay clean. Add new fork-owned files/dirs there as `!/<path>`. The list follows gitignore rules, so first add `!/<dir>` and `/<dir>/*` for each parent directory not listed yet, outermost first: without `/<dir>/*`, every upstream file in it gets formatted too. Write a `[` in a path as `[[]` (`[[]id]`).
- Run `bun install --frozen-lockfile` before the first typecheck, lint or test in a fresh checkout. If `vp` is not on `PATH`, use `bunx vp …` or the `bun run` scripts. Chromium for browser scripts: `bunx playwright@1.63.0 install chromium`.

### PRs
- UI changes need screenshots of demo data (the repo is public): `scripts/pr-shots.mjs` (usage in its header; `--shots` for dialogs and other states).

### CLI package
Run coverage before packaging. The generated `cli/app/` tree falls under the `cli/**` coverage glob.
```bash
(cd cli && npm install --include=dev --no-package-lock)
bun run cli:pack       # from the root: builds the app and the CLI, writes regent-<version>.tgz to the root
cd cli && npm run dev  # runs cli.js under nodemon
```

### Tests
Before running heavy tests, check the selected files for credentials, flags and server addresses. Without a required flag or credential, some tests skip and others return early. A pass alone doesn't prove a request was sent. See [Writing a test](tests/README.md#writing-a-test).
```bash
bun run check:changed origin/master              # local check of your commits: typecheck, lint, the fast tests they reach
bun run test:fast                                # PR fast tier (--tagsFilter '!kind/*')
bun run test:heavy                               # all heavy Vitest tests (--tagsFilter 'kind/*')
vp test run --tagsFilter 'kind/e2e'              # narrow heavy tests by kind or feature (e.g. 'feature/rtk', 'kind/live && feature/providers')
bun run test                                     # all Vitest tests (fast + heavy)
vp test run tests/unit/capabilities-behaviour.test.js      # single file
(cd kotlin && ./gradlew allTests)                # Kotlin library tests (kotlin/README.md)
bun run coverage                                 # fast tier with coverage
bun run smoke --changed origin/master            # browser UI smoke for affected routes (full suite: bun run smoke)
```
Run the local check before you hand over a change. It leaves the other fast tests, the Kotlin tests, the design token check, the production build and the overall coverage to PR CI: [Tests and CI](REVIEW.md#4-tests-and-ci).

**The suite is expected to be all-green on a plain checkout.** The exception is a test file with an open `flaky-test` issue: see [Flaky tests](tests/README.md#flaky-tests).

### CI tiers and test tagging
- **PR CI** (`.github/workflows/check.yml`, required check `check / Run fastCheck`): the conventions' [check without Gradle](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#a-check-without-gradle) with Regent's commands. It runs the fast tier, which has no browser, Docker or live provider tests, then `bun run check:pr` for the other gates, the Kotlin library's tests included. One run names every gate that failed. It runs on PRs, for the merge queue (`merge_group`) and on pushes to `master`. [Flaky tests](tests/README.md#flaky-tests) says when a failed fast test doesn't fail it. See [Tests and CI](REVIEW.md#4-tests-and-ci) for the gates, coverage rules and local commands.
- **PR size** (`.github/workflows/size.yml`, required check `pr-size / Count changed lines`): fails a PR above 1,500 changed lines of code unless it has the `oversize` label. [Pull request size](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#pull-request-size) says which files don't count and when the label is allowed.
- **Bun and Node versions in CI:** `check.yml` and `nightly.yml` repeat the versions from `packageManager` and `.node-version`, so change all of them together. `check:pr` fails when `check.yml` differs; nothing checks `nightly.yml`.
- **Drift** (`.github/workflows/drift.yml`): daily at `02:45 UTC` or by hand (`gh workflow run drift.yml --ref master`), compares the conventions versions pinned in the workflows with the conventions' releases. It fails when the oldest pin has been [out of date for too long](https://github.com/dev-marzahn/conventions/blob/main/docs/keeping-up.md#the-drift-check), and its log names the file and the newest release. To fix it, merge Renovate's open PR from `renovate/conventions`. If there is none, set every `dev-marzahn/conventions/…@<version>` in `.github/workflows/` to the newest release in one PR.
- **Canary** (`.github/workflows/canary.yml`): a push to `master` triggers a build of `ghcr.io/dev-marzahn/regent:canary` via `docker-image.yml`. While one run is in progress, only the newest push waits: it cancels a run already waiting, and the running one finishes. The commit of a cancelled run gets no canary of its own; the newer run's build includes its changes. After the push to GHCR, the workflow moves the `canary` git tag and replaces the GitHub prerelease. The image version is `<last stable>+<commits since>.<short sha>`.
- **Nightly** (`.github/workflows/nightly.yml`): scheduled daily at `03:00 UTC` and manually dispatchable on `master` (`gh workflow run nightly.yml --ref master`; refuses non-master refs). While one run is in progress, only the newest scheduled or manual run waits: it cancels a run already waiting, and the running one finishes. A scheduled run skips a commit that already has a green nightly run; a run started by hand always tests, and publishes if the tests pass ([Nightly tests](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#nightly-tests)). The conventions' [nightly without Gradle](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#a-nightly-without-gradle) runs two suites: `tests / Heavy tests` (`bun run test:heavy`, including `kind/live`; individual tests decide whether to contact a provider) and `tests / UI smoke` (`bun run smoke --out ui-smoke` in Chromium). If either fails, the run publishes nothing. When both pass, `image` builds `ghcr.io/dev-marzahn/regent:nightly` from the matching `regent:canary` digest with an added `REGENT_CHANNEL=nightly` layer (`scripts/ci/nightly-image.Dockerfile`), verifies it (`scripts/ci/nightly-image.mjs`), tags it and records its digest in the run's `nightly-image` artifact, which a [release](#releasing) reads. If `regent:canary` isn't the tested commit's image, the run builds no image and has no such artifact. Either way, `publish` then force-moves the `nightly` git tag to the tested commit and replaces the `nightly` GitHub prerelease.
- **When a nightly suite fails:** its job summary [names the failed and skipped tests](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#failed-and-skipped-tests), for the UI smoke each new finding. A failed UI smoke also keeps the artifact `UI smoke`, with the screenshots and the details in `report.md`.
- **Prerelease titles:** `Canary <version>` and `Nightly <version>` use the image version without the short SHA (e.g. `Canary 102.11.0+5`).
- **Runs overtaken by a workflow change:** a green canary or nightly run may have left its git tag and prerelease unchanged: see [When a workflow change overtakes a run](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#when-a-workflow-change-overtakes-a-run). Any image the run built is already pushed by then.
- **Retry** (`.github/workflows/retry.yml`): when a canary or nightly run fails only because GitHub had no runner for its jobs, reruns the failed jobs. Its job summary says whether it reran the run or why not: see [When GitHub has no runner](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#when-github-has-no-runner).
- **Retrying a failed canary or nightly by hand:** choose **Re-run failed jobs**, but only on the newest run of that workflow. Rerunning an older run cancels a newer one that is waiting. If a canary's `publish` log says `Stable version changed since the build; rebuild before publishing`, rerunning the failed jobs fails again: choose **Re-run all jobs** on the newest run, or let the next push to `master` build a new canary.
- **Release** (`.github/workflows/release.yml`): by hand on `master`, turns a green nightly into a release without rebuilding its image. See [Releasing](#releasing).
- **Republish a release image** (`.github/workflows/docker-publish.yml`): by hand, rebuilds the image of an existing release tag. See [Publishing](DOCKER.md#publishing). It shares a queue with **Release**, so only one of the two runs at a time.
- **Tagging a heavy test:** untagged tests run in the PR fast tier (`!kind/*`). Tag every heavy test in its `describe(...)` or `it(...)` options with one `kind/*` tag and one `feature/*` tag — e.g. `describe("...", { tags: ["kind/e2e", "feature/rtk"] }, () => { ... })`. Never tag by release. `vite.config.ts` sets `strictTags: true`, so every tag must be registered in `test.tags`:
  - **Kinds:** `kind/docker` (Docker / Docker Compose), `kind/e2e` (live running server), `kind/live` (real external networks or upstream providers), `kind/slow` (>5s per file, spawning git/npm repeatedly, or a test over the [slow-test limit](tests/README.md#slow-tests)), `kind/ui` (heavy UI / browser-driven), `kind/screenshot` (screenshot capture / visual regression).
  - **Features:** `feature/docker`, `feature/providers`, `feature/proxy`, `feature/pxpipe`, `feature/release`, `feature/rtk`, `feature/translator`, `feature/ui` (add new `feature/<area>` entries to `vite.config.ts` `test.tags` when needed).

## Architecture

Read these before working in their areas rather than re-deriving:
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — the full system: request lifecycle, combo/account fallback, OAuth + token refresh, persistence and data model, environment variables.
- [`open-sse/AGENTS.md`](open-sse/AGENTS.md) — the routing/translation engine: its request path, conventions, and how to add a provider, executor or translator. **Read it before editing anything under `open-sse/`.**
- [`kotlin/README.md`](kotlin/README.md) — the Kotlin library: what it does, its rules, its tests and the golden fixtures of the Claude Code request pass. **Read it before editing anything under `kotlin/` or the Claude Code files `open-sse/AGENTS.md` lists.**

### Request flow for translated streaming chat
`src/app/api/v1/*` route (Next rewrite maps `/v1/*` → `/api/v1/*` in `next.config.mjs`)
→ `src/sse/handlers/chat.js` (parse, combo expansion, account-selection loop)
→ `open-sse/handlers/chatCore.js` (detect source format, token savers, retry/refresh, stream setup)
→ `open-sse/translator/*` (client format → provider format)
→ `open-sse/executors/*` (upstream call)
→ `open-sse/translator/*` (provider chunks → client format) → SSE back to client.

`src/sse/` is the app-side entry glue; `open-sse/` is the provider-agnostic engine. Cross that boundary consciously.

New code reads and writes the database through `@/lib/db/index.js` (`src/lib/localDb.js` only re-exports it); the rest of persistence is in `docs/ARCHITECTURE.md`.

## Conventions & gotchas

- **Naming.** Display name is "Elizabeth's Proxy"; machine names (data dir, CLI command, package, headers, keys written into tool configs, User-Agents) use `regent`. Read legacy `9router` names for compatibility (data-dir migration, `X-9Router-*` headers, `9router` provider keys in tool configs, autostart entries) but don't write them in new code. Keep the exceptions: video responses send `x-9router-connection-id` beside `x-regent-connection-id` for older CLIs, and some inherited outbound requests identify themselves as `9router` (e.g. `User-Agent: 9Router` in `src/lib/network/proxyTest.js`). Preserve the MITM root CA name and password salt (renaming breaks trusted certs/stored secrets), the Docker volume name `9router-data` (renaming it starts with an empty volume), the SAML issuer default `urn:9router:sp`, and the `NINE_ROUTER_*` and `NINEROUTER_*` env vars.
- Match the surrounding JavaScript module system (`cli/cli.js` and `custom-server.js` use CommonJS). Write **new UI code in TypeScript**: `src/ui/` holds the design system and app frame, and dashboard pages live under `src/app/`, built from the `src/ui/` components and tokens as `docs/DESIGN.md` says. This UI diverges from upstream on purpose. The backend, `open-sse/` and the remaining legacy pages are JS. `@/*` → `src/*` (`tsconfig.json`, `allowJs`). TypeScript is `typescript@7` (tsgo). Typecheck with `bun run typecheck`; `next build` also type-checks, including Next's route-export rules (route files may only export handlers/config).
- `custom-server.js` wraps the Next server to derive the client IP from the TCP socket and ignore attacker-controlled `X-Forwarded-For` — trusting forwarding headers only from loopback or `TRUSTED_PROXIES`. Preserve this when touching request/IP/rate-limit code.
- **Security first**: authentication, credential/token storage and leaks, header manipulation (`X-Forwarded-For`) and SSRF come before functional logic in every change ([REVIEW.md](REVIEW.md#1-security-always-first)), and every PR carries a security note.
- Versioning: [epoch semver](https://antfu.me/posts/epoch-semver), `{epoch*100+major}.minor.patch`, starting at 100.0.0. Releases come only from `master` (no support branches or backports). A release's version comes from its [`Release` run](#releasing), not from `package.json`. Root and `cli/` share a version. A release with an upstream sync raises at least the minor version (the major if it breaks things); update `forkedFrom` in `package.json` (9router version + commit) when syncing. Fetch `decolua` with `--no-tags` so upstream `v0.5.x` tags don't mix with ours. Changes are logged in `CHANGELOG.md`. `dev-marzahn/conventions` publishes both rolling prereleases with git-cliff notes since the previous publish on that channel and since the last stable tag. `renovate.json` configures Renovate to update only the conventions refs in the workflows, grouping them in one PR per conventions release.
- Commit style is Conventional Commits (`fix(translator): …`, `feat(...)`). Name upstream sync merges `chore(sync): 9router <version>`. Use `chore(release)` only for the [PR after a release](#after-the-release): git-cliff leaves that prefix out of the changelog and release notes. Changes to the release tooling are `ci(release)`.

## Releasing

A release is a nightly that people have already run. The `Release` workflow adds the version to the nightly's image, tags the nightly's commit and publishes the GitHub release. It needs no version bump or other commit first.

1. **Pick the nightly.** This lists the commits of the nightlies that recorded an image, newest first:
   ```bash
   gh api 'repos/dev-marzahn/regent/actions/artifacts?name=nightly-image' \
     --jq '.artifacts[] | select(.expired | not) | "\(.created_at) \(.workflow_run.head_sha)"'
   ```
   - The list includes runs that failed after recording the image. The nightly must also have a green run, so check that `gh run list --workflow nightly.yml --commit <commit> --status success` lists one. `--commit` needs the full SHA.
   - The record expires with the run's artifacts, after 90 days. A nightly without one can't be released.
   - If no nightly has the changes you want, wait until the canary of `master`'s newest commit is published, start a nightly (`gh workflow run nightly.yml --ref master`) and merge nothing until it passes. A merge can replace the canary image it needs. Do the same when that commit has a green nightly but no image record: a nightly started by hand runs again.
   - If `git fetch origin master && git diff --name-status --no-renames <commit> FETCH_HEAD -- .github/workflows` lists a file as `M` or `D`, expect the run to stop at the tag (see [below](#when-a-release-stops)).
2. **Run the workflow** from the **Actions** tab (**Release** → **Run workflow**, on `master`) or a checkout:
   ```bash
   gh workflow run release.yml --ref master -f version=<x.y.z> -f nightly=<commit>
   ```
   - `version`: three numbers without a suffix, higher than the last stable release in the nightly's history.
   - `nightly`: the nightly's commit, 7 to 40 lowercase hex digits.

   The run checks the nightly and the version, pushes the nightly's image with the version added but without a tag, and health-checks it. Then it creates the tag `v<x.y.z>` and the GitHub release, titled `<x.y.z>`, with notes from git-cliff and `cliff.toml`. Last, it points the image tag `<x.y.z>` at the new image, and each of `latest`, `<x>` and `<x.y>` for which this is the highest stable release (overall, in that major, in that minor).
3. **Add the upgrade notes.** Append `## Upgrade notes` to the generated notes. List the manual steps operators must take, or write "none". Pass the **full body** to `gh release edit v<x.y.z> --notes-file <file>` for this and any later edits. [Upgrading](docs/UPDATES.md#upgrading) directs operators there.
4. **Open the [PR after the release](#after-the-release).**

### When a release stops

The job that failed says how far the release got. To rerun, fix the cause and choose **Re-run failed jobs** on the same run.

| Failed job | State | What to do |
| --- | --- | --- |
| **Check the branch** | Nothing is made. | The run wasn't started on `master`. Start a new one with `--ref master`. |
| **Check the nightly** | Nothing is made. | Start a new run with the input the error asks for. The conventions list [each message](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#when-a-promotion-is-refused). |
| **Add the release version to the nightly image** | No tag and no release. An image without a tag may be in GHCR. | If the nightly's image record is missing or expired, start a new run with another nightly. Otherwise read the log and rerun. |
| **Publish the GitHub release**, before the tag | No tag and no release. | If `master` has changed or deleted workflow files since the nightly's commit, GitHub refuses the tag and the error prints a `gh api … -f ref=refs/tags/v<x.y.z> -f sha=<commit>` command. Run it as printed, with a `gh` login that has the [scopes it needs](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#when-github-refuses-the-tag), then rerun. |
| **Publish the GitHub release**, after the tag | The tag exists, the release doesn't. | Rerun. To release another version instead, delete the tag first: the next notes start at the last stable tag and would miss the commits before it. |
| **Publish the GitHub release**, with `A tag is never moved` or `is already released` | Someone else put the tag on another commit or released the version after the check. | A rerun fails again. Start a new run with a higher version. |
| **Move the image tags** | The release is public, but some or all image tags haven't moved. | Rerun. A new run refuses a version that is already released. |

### After the release

`package.json`, `cli/package.json` and `CHANGELOG.md` catch up in an ordinary PR to `master`. Until it merges, canary and nightly images and source checkouts still [compare updates with the old version](docs/UPDATES.md#update-notice).

1. On a branch from `master`, set `version` in `package.json` and `cli/package.json` to `<x.y.z>`.
2. Fetch the tag and add the changelog entry, where `v<prev>` is the stable release before this one:
   ```bash
   git fetch origin tag v<x.y.z>
   bunx git-cliff@2.14.2 v<prev>..v<x.y.z> --prepend CHANGELOG.md
   ```
3. Title the PR `chore(release): v<x.y.z>`.
