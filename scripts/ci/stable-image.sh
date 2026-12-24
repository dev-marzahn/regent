#!/usr/bin/env bash
set -euo pipefail

[[ "$#" -eq 4 ]] || {
  echo "usage: stable-image.sh <image> <commit> <version> <nightly run id>" >&2
  echo "pushes the nightly's image with the release version by digest, moves no tag, and writes digest= to GITHUB_OUTPUT" >&2
  exit 2
}
image=$1
commit=$2
version=$3
nightly_run=$4
here="$(dirname "${BASH_SOURCE[0]}")"
work="$(mktemp -d)"
trap 'rm -rf "$work"' EXIT

refuse() {
  echo "::error title=Release refused::$1"
  exit 1
}

image_json() {
  docker buildx imagetools inspect --format '{{json .Image}}' "${image}@$1"
}

gh run download "$nightly_run" --repo "$GITHUB_REPOSITORY" --name nightly-image --dir "$work" ||
  refuse "The nightly image record of run ${nightly_run} could not be downloaded. A nightly that built no image has none: release another nightly."
nightly_digest="$(jq -er --arg commit "$commit" \
  'select(.commit == $commit) | .digest | select(test("^sha256:[0-9a-f]{64}$"))' "$work/nightly-image.json")" ||
  refuse "The nightly image record of run ${nightly_run} names no image of ${commit}."

image_json "$nightly_digest" >"$work/nightly.json" ||
  refuse "The nightly image ${image}@${nightly_digest} could not be read from the registry."
platforms="$(node "$here/nightly-image.mjs" platforms <"$work/nightly.json")" ||
  refuse "The nightly image ${image}@${nightly_digest} names no platforms."

digest="$(bash "$here/push-image-layer.sh" "$image" "$platforms" "$here/stable-image.Dockerfile" \
  "NIGHTLY_IMAGE=${image}@${nightly_digest}" "RELEASE_VERSION=${version}")"

image_json "$digest" >"$work/stable.json"
node "$here/nightly-image.mjs" verify-stable "$commit" "$version" "$work/nightly.json" <"$work/stable.json" ||
  refuse "${image}@${digest} is not the nightly image ${nightly_digest} with only the release version ${version} added."

echo "digest=${digest}" >>"$GITHUB_OUTPUT"
echo "Release image \`${image}@${digest}\`: the layers of nightly \`${nightly_digest}\` with \`REGENT_RELEASE_VERSION=${version}\` (${platforms})." |
  tee -a "$GITHUB_STEP_SUMMARY"
