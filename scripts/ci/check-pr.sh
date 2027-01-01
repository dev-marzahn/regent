#!/usr/bin/env bash
set -euo pipefail
: "${GITHUB_EVENT_NAME:?}" "${GITHUB_STEP_SUMMARY:?}" "${GITHUB_WORKFLOW_REF:?}"

workflow=".github/workflows/$(basename "${GITHUB_WORKFLOW_REF%%@*}")"
is_nightly() {
  [ "$workflow" = .github/workflows/nightly.yml ]
}
is_nightly || : "${BASE_SHA:?}"

status=0
check() {
  local name="$1"
  shift
  echo "::group::$name"
  local passed=true
  "$@" || passed=false
  echo "::endgroup::"
  if [ "$passed" = false ]; then
    echo "::error::$name failed"
    status=1
  fi
}

in_summary() {
  "$@" | tee -a "$GITHUB_STEP_SUMMARY"
}

version_is_pinned() {
  local found="$1" expected="$2"
  echo "Found $found"
  [ "$found" = "$expected" ] && return
  echo "Expected $expected, found $found. Set the version in $workflow."
  return 1
}

ffmpeg_series_is_supported() {
  local found
  found="$(ffmpeg -hide_banner -version)"
  found="${found%%$'\n'*}"
  echo "Found $found"
  [[ "$found" =~ ^ffmpeg\ version\ [6-8]\. ]] && return
  echo "Expected ffmpeg 6, 7 or 8, found $found. $workflow installs it."
  return 1
}

kotlin_changed() {
  ! git diff --quiet "$BASE_SHA" HEAD -- kotlin ':!*.md'
}

check "Node version" version_is_pinned "$(node --version)" "v$(<.node-version)"
check "Bun version" version_is_pinned "bun@$(bun --version)" "$(node -p 'require("./package.json").packageManager')"
if is_nightly || kotlin_changed; then
  check "Kotlin tests" kotlin/gradlew -p kotlin allTests
fi
check "Typecheck" bun run typecheck
check "Design lint" bun run lint:design
check "Design tokens" bun run design:check
if is_nightly; then
  check "ffmpeg version" ffmpeg_series_is_supported
  check "Production build" env DATA_DIR="$(mktemp -d)" bun run build
  check "Coverage summary" in_summary node scripts/ci/coverage-summary.mjs
  check "Overall coverage" in_summary node scripts/ci/coverage-ratchet.mjs check
else
  check "Lint of changed files" scripts/ci/lint-changed.sh "$BASE_SHA"
fi
if [ "$GITHUB_EVENT_NAME" = pull_request ]; then
  check "Changed-line coverage" in_summary node scripts/ci/diff-coverage.mjs "$BASE_SHA"
fi
exit "$status"
