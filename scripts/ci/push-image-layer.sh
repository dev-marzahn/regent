#!/usr/bin/env bash
set -euo pipefail

[[ "$#" -ge 4 ]] || {
  echo "usage: push-image-layer.sh <image> <platforms> <dockerfile> <build arg>..." >&2
  echo "builds the Dockerfile without a context, pushes it by digest, moves no tag, and prints the digest" >&2
  exit 2
}
image=$1
platforms=$2
dockerfile=$3
shift 3
metadata="$(mktemp)"
trap 'rm -f "$metadata"' EXIT

docker buildx build \
  --platform "$platforms" \
  "${@/#/--build-arg=}" \
  --provenance=false \
  --sbom=false \
  --metadata-file "$metadata" \
  --output "type=image,name=${image},push-by-digest=true,name-canonical=true,push=true" \
  - <"$dockerfile" >&2

jq -er '."containerimage.digest" // "" | select(test("^sha256:[0-9a-f]{64}$"))' "$metadata" || {
  echo "::error::The build of ${dockerfile} for ${image} reported no image digest." >&2
  exit 1
}
