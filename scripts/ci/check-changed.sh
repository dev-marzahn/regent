#!/usr/bin/env bash
set -euo pipefail
base="${1:?usage: check-changed.sh <base-ref>}"

deleted_importable="$(git diff --name-only --no-renames --diff-filter=D "$base"...HEAD -- ':!*.test.js' ':!*.md')"
if [ -n "$deleted_importable" ]; then
  echo "Running every fast test: the import graph can't show who still imports a deleted file."
  tests=(--coverage.changed="$base")
else
  tests=(--changed "$base")
fi

bun run typecheck
scripts/ci/lint-changed.sh "$base"
bun run lint:design
bun run test:fast "${tests[@]}" --coverage \
  --reporter=default \
  --reporter=junit --outputFile.junit=reports/junit/junit.xml \
  --reporter=json --outputFile.json=reports/vitest.json
node scripts/ci/diff-coverage.mjs "$base"
node scripts/ci/slow-tests.mjs reports/vitest.json
