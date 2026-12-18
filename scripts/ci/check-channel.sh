#!/usr/bin/env bash
set -euo pipefail

channel=${1:?}
commit=${2:?}
tag="refs/tags/$channel"
if git rev-parse -q --verify "$tag" >/dev/null && ! git merge-base --is-ancestor "$tag" "$commit"; then
  echo "::error::Refusing to move $channel backwards or across histories to $commit."
  exit 1
fi
