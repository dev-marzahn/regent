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
- After an upstream 9router sync (upstream uses npm), don't merge their `package-lock.json`: take the merged `package.json`, run `bun install`, and commit the regenerated `bun.lock`. Then run `bun run providers:catalog` and commit the Kotlin library's [provider catalog](kotlin/README.md#updating-the-catalog) if it changed. A fast test fails while the catalog is stale.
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
The live and e2e tests are opt-in: they skip unless you set their environment variable. [Opt-in tests](tests/README.md#opt-in-tests) gives the command for each and what it needs. A pass alone doesn't prove a request was sent.
```bash
bun run check:changed origin/master              # local check of your commits: typecheck, lint, the fast tests they reach
bun run test:fast                                # PR fast tier (--tagsFilter '!kind/*')
bun run test:heavy                               # heavy tests except the opt-in ones
vp test run --tagsFilter 'kind/slow'             # narrow heavy tests by kind or feature (e.g. 'feature/docker', 'kind/ui && feature/ui')
bun run test                                     # all Vitest tests (fast + heavy); the opt-in ones skip
vp test run tests/unit/capabilities-behaviour.test.js      # single file
(cd kotlin && ./gradlew allTests)                # Kotlin library tests (kotlin/README.md)
bun run coverage                                 # fast tier with coverage
bun run smoke --changed origin/master            # browser UI smoke for affected routes (full suite: bun run smoke)
```
Run the local check before you hand over a change. It leaves the other fast tests, the Kotlin tests and the design token check to PR CI, and the heavy tests, the production build and the overall coverage to the nightly: [Tests and CI](REVIEW.md#4-tests-and-ci).

**The suite is expected to be all-green on a plain checkout.** The exception is a test file with an open `flaky-test` issue: see [Flaky tests](tests/README.md#flaky-tests).

### CI tiers and test tagging
- **PR CI** (`.github/workflows/check.yml`, required check `check / Run fastCheck`): the conventions' [check without Gradle](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#a-check-without-gradle) with Regent's commands. It has to finish in under 5 minutes on GitHub's free runner, so what doesn't fit runs only in the nightly. It runs the fast tier, which has no browser, Docker, ffmpeg or live provider tests, then `bun run check:pr`: the Node and Bun versions, the typecheck, the lint of changed files, the design lint, the design tokens, on a PR the coverage of changed lines, and the Kotlin library's tests if the change touches `kotlin/` (other than its Markdown). One run names every gate that failed. It runs on PRs, for the merge queue (`merge_group`) and on pushes to `master`. [Flaky tests](tests/README.md#flaky-tests) says when a failed fast test doesn't fail it. See [Tests and CI](REVIEW.md#4-tests-and-ci) for the gates, coverage rules and local commands.
- **PR size** (`.github/workflows/size.yml`, required check `pr-size / Count changed lines`): fails a PR above 1,500 changed lines of code unless it has the `oversize` label. [Pull request size](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#pull-request-size) says which files don't count and when the label is allowed.
- **Bun and Node versions in CI:** `check.yml` and `nightly.yml` repeat the versions from `packageManager` and `.node-version`, so change all of them together. `check:pr` checks only the workflow it runs in: PR CI fails when `check.yml` differs, the nightly when `nightly.yml` does.
- **Drift** (`.github/workflows/drift.yml`): daily at `02:45 UTC` or by hand (`gh workflow run drift.yml --ref master`), compares the conventions versions pinned in the workflows with the conventions' releases. It fails when the oldest pin has been [out of date for too long](https://github.com/dev-marzahn/conventions/blob/main/docs/keeping-up.md#the-drift-check), and its log names the file and the newest release. To fix it, merge Renovate's open PR from `renovate/conventions`. If there is none, set every `dev-marzahn/conventions/…@<version>` in `.github/workflows/` to the newest release in one PR.
- **Canary** (`.github/workflows/canary.yml`): a push to `master` publishes the image `ghcr.io/dev-marzahn/regent:canary`, the git tag `canary` and its GitHub prerelease, without the nightly's tests.
- **Nightly** (`.github/workflows/nightly.yml`): daily at `03:00 UTC` or by hand (`gh workflow run nightly.yml --ref master`), runs three suites side by side. When all pass, it builds the image `ghcr.io/dev-marzahn/regent:nightly` from the tested commit and publishes it with the git tag `nightly` and its GitHub prerelease. A scheduled run [skips a commit that already passed](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#nightly-tests). Start it by hand only on `master`: a run on another branch can publish that branch as `nightly`. The suites:
  - `tests / Check`: the fast tier, where [every failed test counts](tests/README.md#flaky-tests), then `bun run check:pr`, also after a failed test. Here `check:pr` always runs the Kotlin tests, and adds the production build, the overall coverage and the ffmpeg version, which PR CI doesn't check. It leaves out the two gates that compare with a base commit: the lint of changed files and the coverage of changed lines.
  - `tests / Heavy tests`: `bun run test:heavy`, which leaves out the [opt-in tests](tests/README.md#opt-in-tests).
  - `tests / UI smoke`: `bun run smoke --out ui-smoke` in Chromium.
- **How both publish:** the conventions explain [when a green run publishes nothing](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#canary-and-nightly), [the version and the prerelease](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#prerelease-version-and-publication) and [the images](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#docker-images). `canary.yml` and `nightly.yml` each describe Regent's image under `images` (name, port, health path, build arguments), so change both together.
- **When a nightly suite fails:** its job summary [names the failed and skipped tests](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#failed-and-skipped-tests), for the UI smoke each new finding. The summary doesn't name a failed gate of `Check`: the run's annotations do, as `<gate> failed`. A failed UI smoke also keeps the artifact `UI smoke`, with the screenshots and the details in `report.md`.
- **Retry** (`.github/workflows/retry.yml`): reruns a canary or nightly that failed only because [GitHub had no runner](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#when-github-has-no-runner) for its jobs.
- **Retrying a failed canary or nightly by hand:** the conventions say [what to rerun for each failure](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#when-an-image-run-fails). Rerun only the newest run of that workflow: rerunning an older one cancels a newer one that is waiting.
- **Promote a nightly** (`.github/workflows/release.yml`): by hand, turns a green nightly into a release once a reviewer approves it. See [Releasing](#releasing).
- **Tagging a heavy test:** untagged tests run in the PR fast tier (`!kind/*`). Tag every heavy test in its `describe(...)` or `it(...)` options with one `kind/*` tag and one `feature/*` tag — e.g. `describe("...", { tags: ["kind/e2e", "feature/rtk"] }, () => { ... })`. If every test in a file is heavy, tag the file instead, with the lines `// @module-tag kind/slow` and `// @module-tag feature/ui` at its top. Keep a fast test on each path that costs money, signs someone in or protects a secret. Never tag by release. `vite.config.ts` sets `strictTags: true`, so every tag must be registered in `test.tags`:
  - **Kinds:** `kind/docker` (Docker / Docker Compose), `kind/e2e` (opt-in: a running Regent), `kind/ffmpeg` (a real `ffmpeg`), `kind/live` (opt-in: real external networks or upstream providers), `kind/slow` (>5s per file, spawning git/npm repeatedly, a test over the [slow-test limit](tests/README.md#slow-tests), or a file among the slowest of the fast tier when PR CI gets too slow), `kind/ui` (heavy UI / browser-driven), `kind/screenshot` (screenshot capture / visual regression).
  - **File names, all heavy:** a file whose tests are all heavy ends in `.browser.test.js` if it is `kind/ui`, otherwise in `.slow.test.js`, unless it is opt-in. PR CI doesn't load files with these endings or the opt-in ones, which saves the time to import them, so never put a fast test in one: it would run only in the nightly.
  - **File names, opt-in:** the file of an opt-in test (`kind/live`, `kind/e2e`) must end in `.real.test.js`, `.live.test.js` or `.e2e.test.js`: `bun run test:heavy` leaves those files out by name, and lists an opt-in test in any other file as skipped. Never give another heavy test's file one of these endings, or the nightly doesn't run it.
  - **Features:** `feature/backup`, `feature/docker`, `feature/providers`, `feature/proxy`, `feature/pxpipe`, `feature/rtk`, `feature/tooling`, `feature/translator`, `feature/ui` (add new `feature/<area>` entries to `vite.config.ts` `test.tags` when needed).

## Architecture

Read these before working in their areas rather than re-deriving:
- [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) — the full system: request lifecycle, combo/account fallback, OAuth + token refresh, persistence and data model, environment variables.
- [`open-sse/AGENTS.md`](open-sse/AGENTS.md) — the routing/translation engine: its request path, conventions, and how to add a provider, executor or translator. **Read it before editing anything under `open-sse/`.**
- [`kotlin/README.md`](kotlin/README.md) — the Kotlin library: its provider catalog, its part in Claude Code requests, its rules, its tests and the golden fixtures of the Claude Code request pass. **Read it before editing anything under `kotlin/` or the Claude Code files `open-sse/AGENTS.md` lists.**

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
- Versioning: [epoch semver](https://antfu.me/posts/epoch-semver), `{epoch*100+major}.minor.patch`, starting at 100.0.0. Releases come only from `master` (no support branches or backports). You [type a release's version when you promote the nightly](#releasing), and the run publishes it as the git tag `v<x.y.z>`. The app and the CLI [take their version from the release tag](docs/UPDATES.md#checking-the-running-version): no file is bumped, and neither `package.json` nor `cli/package.json` has a `version`. What changed is on the [releases page](https://github.com/dev-marzahn/regent/releases). A release with an upstream sync raises at least the minor version (the major if it breaks things). When syncing, update `forkedFrom` in `package.json` (9router version + commit) and set `FORKED_FROM_VERSION` in `canary.yml` and `nightly.yml` to the same 9router version: it becomes the image's label `dev.regent.forked-from`, and a fast test fails when the three differ. If the sync brings back upstream's `CHANGELOG.md` or a top-level `version` in `package.json` or `cli/package.json`, drop them. Fetch `decolua` with `--no-tags` so upstream `v0.5.x` tags don't mix with ours. `renovate.json` configures Renovate to update only the conventions refs in the workflows, grouping them in one PR per conventions release. In that PR, set the conventions links under [Releasing](#releasing) to the same version and check that the steps there still match: they describe the version `release.yml` pins.
- Commit style is Conventional Commits (`fix(translator): …`, `feat(...)`). Name upstream sync merges `chore(sync): 9router <version>`. Changes to the release tooling are `ci(release)`, not `chore(release)`, which git-cliff leaves out of the release notes.

## Releasing

A release is a nightly that people have already run, [promoted](https://github.com/dev-marzahn/conventions/blob/109.0.0/docs/workflows.md#promoting-a-nightly) with one run by hand. The run gives the nightly's image the release version without rebuilding it, builds and signs the [Kotlin library](kotlin/README.md#using-the-published-library) from the nightly's commit, waits for [approval](#approving-a-release), then publishes the git tag, the GitHub release, the image tags and the library. It needs no version bump or other commit, before or after.

1. **Pick the nightly.** This lists the commits of the green nightlies that still have an image to release, newest first:
   ```bash
   gh run list --workflow nightly.yml --branch master --status success --json createdAt,headSha,databaseId \
     --jq '.[] | "\(.createdAt) \(.headSha) \(.databaseId)"' |
     while read -r created commit run; do
       gh api "repos/dev-marzahn/regent/actions/runs/$run/artifacts?name=docker-images" \
         --jq ".artifacts[] | select(.expired | not) | \"$created $commit\""
     done
   ```
   - It leaves out a nightly without the artifact `docker-images`, which names the image to release and [expires](https://github.com/dev-marzahn/conventions/blob/109.0.0/docs/workflows.md#promoting-an-image).
   - If the list is empty or no nightly in it has the changes you want, start one (`gh workflow run nightly.yml --ref master`) and wait until it is green.
   - If `master` has changed or removed a workflow file since the nightly's commit, the run stops at the tag, after the approval, and you [create it yourself](https://github.com/dev-marzahn/conventions/blob/109.0.0/docs/workflows.md#when-github-refuses-the-tag).
2. **Run the workflow** from the **Actions** tab (**Promote a nightly** → **Run workflow**, on `master`) or a checkout:
   ```bash
   gh workflow run release.yml --ref master -f version=<x.y.z> -f nightly=<commit>
   ```
   - `version`: three numbers without a suffix, `100.0.0` or higher, and higher than the last stable release in the nightly's history.
   - `nightly`: the nightly's commit, at least its first 7 digits. Empty takes the current nightly, which can be newer than the one people ran.

   Start one release at a time. While one runs or waits for approval, only one more can queue: a third cancels the queued one.
3. **[Approve the release](#approving-a-release)** when the run waits at the job `Publish the release`.
4. **Check the release.** When the run is green, `gh release view v<x.y.z>` shows the release, and this prints `<x.y.z>` and `release`:
   ```bash
   docker run --rm --pull always --entrypoint printenv ghcr.io/dev-marzahn/regent:<x.y.z> APP_VERSION APP_CHANNEL
   ```
   Repeat it with each of the tags `<x.y>`, `<x>` and `latest` that [should be on this release](docs/UPDATES.md#docker-image-tags).

   Then check the library, a few minutes after the run because GitHub Pages deploys it on its own. From the repo root, this prints `Good signature`:
   ```bash
   version=<x.y.z>
   pom=https://dev-marzahn.github.io/regent/maven/dev/marzahn/regent/providers/$version/providers-$version.pom
   folder=$(mktemp -d)
   curl --fail --silent --show-error --output "$folder/pom" "$pom" --output "$folder/pom.asc" "$pom.asc" &&
     gpg --homedir "$folder" --quiet --import keys/regent-release.asc &&
     gpg --homedir "$folder" --verify "$folder/pom.asc" "$folder/pom"
   ```
5. **Add the upgrade notes.** Append `## Upgrade notes` to the generated notes. List the manual steps operators must take, or write "none". Pass the **full body** to `gh release edit v<x.y.z> --notes-file <file>` for this and any later edits. [Upgrading](docs/UPDATES.md#upgrading) directs operators there. That finishes the release.

### Approving a release

The job `Publish the release` runs in the GitHub environment `release` and waits until a required reviewer of that environment approves it. Until then there is no git tag, GitHub release or image tag. The release's image is already in the registry, only under its digest, and the signed library is only the run's artifact `signed-library`.

Before you approve, read the release notes in the run's summary, under `Prepare the release`. Check that they list the changes you mean to release. If a warning above them says that they list no commit, follow [When the notes list no commit](https://github.com/dev-marzahn/conventions/blob/109.0.0/docs/workflows.md#when-the-notes-list-no-commit). Then choose **Review deployments** on the run's page, select `release`, and choose **Approve and deploy** or **Reject**. The conventions describe [the review](https://github.com/dev-marzahn/conventions/blob/109.0.0/docs/workflows.md#the-review-before-a-release) and what to do [after a rejected or expired one](https://github.com/dev-marzahn/conventions/blob/109.0.0/docs/workflows.md#when-a-release-is-rejected-or-expires).

### When a release stops

If you rerun a failed `Publish the release`, it waits for approval again, even if you approved it before.

The conventions list each message and what to do about it: for the jobs `check`, `images` and `release` under [When a promotion is refused](https://github.com/dev-marzahn/conventions/blob/109.0.0/docs/workflows.md#when-a-promotion-is-refused), for `image-tags` under [When an image run fails](https://github.com/dev-marzahn/conventions/blob/109.0.0/docs/workflows.md#when-an-image-run-fails).

#### When the library fails

- **`library`** fails before the approval, and nothing is published. What to do depends on the message:
  - A missing secret, a wrong password or GitHub Pages: correct it as in [the setup](#setting-up-the-librarys-signature-and-address). If you didn't change `keys/regent-release.asc`, re-running the failed jobs is enough.
  - A missing or wrong public key, or a key with a subkey for signing: correct it as in the setup and merge `keys/regent-release.asc` to `master`. Then [run the workflow](#releasing) again on `master` with the same version and nightly. A re-run isn't enough, because it uses the key file of the old run's commit.
  - The library doesn't build at the nightly's commit: merge a fix to `master` and release a later nightly.
- **`publish-library`** fails after the release is out. The release and its images stay as they are. Re-run the failed jobs. The job `Publish the library` pushes nothing when it fails. If it says that the version is already published, the library is on the branch `gh-pages` and only the deployment can be missing: start it with `gh api --method POST repos/dev-marzahn/regent/pages/builds`.

If a re-run can't help, because the fix is a change to `master` or GitHub no longer allows re-running the run, publish the library of the existing release by itself:

```bash
gh workflow run library.yml --ref master -f version=<x.y.z>
```

It builds the library from the release's tag, signs and publishes it with the scripts on `master`, and asks for no approval. It works for a release whose `kotlin/providers/build.gradle.kts` has a `publishing` block. A published version is never changed or removed: correct it with a new release.

### Setting up the library's signature and address

Needed once, and again only to replace the key. It takes an admin of the repo.

1. **The key.** Create a PGP key with a password and without subkeys: `gpg --quick-gen-key "Regent releases" rsa4096 sign never` asks for the password. Apps trust the primary key, so a release stops if a subkey signs. Commit only its public half as `keys/regent-release.asc` (`gpg --armor --export <fingerprint>`). Apps check the library with that file, so after replacing the key they need the new one.
2. **The secrets.** Create the GitHub environment `library-signing`, without reviewers and with `master` as its only deployment branch. Give it two secrets: `PGP_SIGNING_KEY`, the private key as `gpg --armor --export-secret-keys <fingerprint>` prints it, and `PGP_SIGNING_PASSWORD`. Don't store them as repository secrets, which every workflow can read.
3. **The address.** In a checkout of [conventions](https://github.com/dev-marzahn/conventions), run `.github/release-this-repo/enable-pages.sh dev-marzahn/regent`. It creates the branch `gh-pages` if it is missing, and makes GitHub Pages deploy from it.

### Correcting a released image

The workflows never rebuild or replace the image of a released version. Merge the fix to `master`, let a nightly pass on it and release that nightly under a higher version.
