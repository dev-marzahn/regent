#!/usr/bin/env bash
set -euo pipefail

[[ "$#" -ge 2 && "$1" =~ ^[^@]+@sha256:[0-9a-f]{64}$ ]] || {
  echo "usage: move-image-tags.sh <image>@<digest> <tag>..." >&2
  exit 2
}
source=$1
image=${source%@*}
digest=${source#*@}
shift

for tag in "$@"; do
  docker buildx imagetools create --tag "${image}:${tag}" "$source"
  tagged="$(docker buildx imagetools inspect --format '{{json .Manifest}}' "${image}:${tag}" | jq -r .digest)"
  if [[ "$tagged" != "$digest" ]]; then
    echo "::error::${image}:${tag} points at ${tagged}, expected ${digest}"
    exit 1
  fi
  echo "- \`${image}:${tag}\` is \`${digest}\`" | tee -a "$GITHUB_STEP_SUMMARY"
done
