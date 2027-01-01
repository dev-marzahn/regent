# REVIEW.md

How to review a change in this repo. CLAUDE.md covers how to build, this file covers how to check.

Do the hands-on checks yourself rather than inferring them from the code or the author's report. Changes to the request path, pricing/billing, budgets or auth always get hands-on requests against a fake OpenAI-compatible upstream.

## Setup

Start with the frozen-lockfile install under [Commands](CLAUDE.md#commands), then run `bun run kotlin:build` (needs a [JDK](README.md#other-ways-to-run)): the server command below doesn't build the Kotlin library itself. Use the isolated server below for review. CLI settings can reach files outside `DATA_DIR`, such as `~/.codex`. Before testing those settings, use a disposable home and point any tool-specific config overrides at disposable directories too.

Set `INITIAL_PASSWORD` in your shell to a unique throwaway password. Start a loopback instance with a fresh session secret:
```bash
review_dir=$(mktemp -d) &&
review_secret=$(openssl rand -hex 32) &&
HOME="$review_dir" XDG_CONFIG_HOME="$review_dir/.config" USERPROFILE="$review_dir" APPDATA="$review_dir/AppData" \
DATA_DIR="$review_dir/data" JWT_SECRET="$review_secret" INITIAL_PASSWORD="${INITIAL_PASSWORD:?Set a throwaway password}" \
PORT=20137 BASE_URL=http://localhost:20137 NEXT_PUBLIC_BASE_URL=http://localhost:20137 \
bunx next dev --webpack --hostname 127.0.0.1 --port 20137
```
Log in with the throwaway password. Seed demo data through the dashboard or API. Stop the server when done.

## Order of review

### 1. Security (always first)
- **Auth:** every new/changed route is behind the dashboard guard, or deliberately public with a comment and an entry in the auth-gate test allow-list. API keys must not open dashboard routes; dashboard sessions must not stand in for API keys where a key is required.
- **Secrets:** no key, token, cookie, password, `Authorization` header or proxy `user:pass` in GET responses, logs, error bodies, traces, screenshots, backups (unless intended) or the URL. Write-only secrets report only "configured".
- **Isolation (reseller):** one API key never sees another key's data. Customer-facing responses expose no provider, account, upstream URL, internal ids or raw cost.
- **Input:** validation on every body/query field; CR/LF rejected where it ends up in headers or email.
- **SSRF:** user-supplied URLs/hosts go through `src/shared/utils/ssrfGuard.js`; no redirects followed to private targets.
- **Client IP:** rate limits and IP checks use `getClientIp` (custom-server.js trust rules), never raw `X-Forwarded-For`.
- **Fail-open vs fail-closed:** helpers on the request path (RTK, tracing, notifications) must never break a request; access controls (budgets with a hard stop, auth) must not silently open.

### 2. Does it work (hands-on)
- Exercise the changed flows in your instance, with a fake OpenAI-compatible upstream when traffic is needed. Seed what you need.
- UI: every changed page/state at desktop 1440 and mobile 375 (touch emulation; `scripts/pr-shots.mjs` has it), light and dark. Check:
  - no horizontal overflow: `document.documentElement.scrollWidth === document.documentElement.clientWidth`, nothing past the right edge
  - no console errors, no unexpected 4xx/5xx
  - tap targets ≥ 40px on mobile; text fields 16px (no iOS zoom)
  - nothing that only works on hover; hover-only hints hidden on touch
  - empty, loading and error states; long names/URLs truncate or wrap
  - dialogs open as bottom sheets on mobile with reachable actions
- **Open the PR's screenshots yourself** and compare against what you saw. Stray hover highlights, clipped text and cut-off controls count as findings.
- Backend: the behaviour claimed in the PR body actually happens (status codes, stored rows, emails in the catcher, etc.).

### 3. Design system
- Check the [shared design pin](docs/DESIGN.md#tokens) and [UI lint rules](docs/DESIGN.md#lint-rules), including font sizes and motion durations. Use `src/ui` components.
- Check [workbench navigation and creation](docs/DESIGN.md#workbench-list--detail) and use `Dialog` or `ConfirmDialog` for dialogs.

### 4. Tests and CI
- Check the job summary of the required check `pr-size / Count changed lines` for the per-file count, which only CI makes. If the PR exceeds the [size limit](CLAUDE.md#ci-tiers-and-test-tagging), split it, unless it qualifies for the [`oversize` label](https://github.com/dev-marzahn/conventions/blob/main/docs/workflows.md#pull-request-size).
- Commit, then run the local check: `bun run check:changed origin/master`. It runs the typecheck, Oxlint on changed files, the design lint, the fast tests the change reaches through imports, the 80% coverage rule on changed lines and the [slow-test limit](tests/README.md#slow-tests). A change the import graph can't follow, such as `bun.lock`, `kotlin/` or a deleted file (other than a `*.test.js` or `*.md`), runs every fast test.
- Require PR CI (`check / Run fastCheck`) to pass on the branch. The merge queue and pushes to `master` run it without the 80% rule. The local check leaves it the design token check, the fast tests the change doesn't reach and, for a change to `kotlin/`, the Kotlin tests. A test that reads a changed file from disk without importing or [declaring](tests/README.md#writing-a-test) it may fail only there. The heavy tests, the production build and the overall coverage ratchet run only in the [nightly](CLAUDE.md#ci-tiers-and-test-tagging): run the ones the change can break by hand. A pass can include failed tests: read each one in the job summary against the [flaky-test rule](tests/README.md#flaky-tests). After the fast tests, CI runs its other gates with `bun run check:pr`, which needs CI's environment variables. To run a gate of PR CI or the nightly by itself:
  ```bash
  (cd kotlin && ./gradlew allTests)                 # Kotlin library tests
  bun run typecheck
  scripts/ci/lint-changed.sh origin/master          # Oxlint on changed files, incl. no legacy @/shared/components in new UI
  bun run lint:design
  bun run design:check
  bun run build                                     # Next production build
  bun run coverage                                  # fast tier (`bun run test:fast --coverage`), then:
  node scripts/ci/diff-coverage.mjs origin/master   # ≥ 80% of changed executable lines covered (waived only by the coverage-exempt label)
  node scripts/ci/coverage-ratchet.mjs check        # overall line coverage may fall up to 0.1 percentage points below tests/__baseline__/coverage.json
  ```
- Run the [heavy tests and browser smoke](CLAUDE.md#tests) locally for the areas the change affects.
- Check heavy tests against the [tagging rule](CLAUDE.md#ci-tiers-and-test-tagging).
- New `bun run smoke` findings get fixed, not added to `scripts/ui-smoke/baseline.txt`, unless the PR explains why.
- A PR that adds a dialog, drawer, sheet or menu adds its state to `scripts/ui-smoke/states.json` (same format as pr-shots `--shots`: `name`, `route`, `steps`, `selector` on the dialog), so the smoke opens it at [each width](tests/README.md#browser-smoke). A state without a `selector` needs a `waitFor` step. Check `bun run smoke --states <name>` passes. A changed one keeps its state working.
- Baselines (`design-lint-baseline.txt`, `coverage.json`) may only move in the good direction: fewer violations, higher coverage.
- New behaviour has tests that would fail without the change (spot-check by reverting a line). Security properties get explicit tests.
- No new entries in any baseline without a reason in the PR.
- Migrations: numbered after master's latest, apply on an empty DB and on an existing one; the PR's Merge Danger says it's hard to undo.

### 5. The PR itself
- Summary / Evidence / Merge Danger present, security note present, no attribution lines, Conventional Commit title.
- Evidence shows the actual state that changed (dialog open, error shown), demo data only (the repo is public).
