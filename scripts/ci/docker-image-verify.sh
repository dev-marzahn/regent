#!/usr/bin/env bash
set -Eeuo pipefail

smoke_image() {
  if [[ "$#" -ne 5 ]]; then
    echo "Usage: $0 smoke <image-ref> <platform> <container-name> <max-attempts> <label>" >&2
    exit 2
  fi

  local image_ref="$1"
  local platform="$2"
  smoke_container="$3"
  local max_attempts="$4"
  local label="$5"

  [[ "$max_attempts" =~ ^[1-9][0-9]*$ ]] || { echo "Invalid max attempts: $max_attempts" >&2; exit 2; }

  cleanup_container() {
    if [[ -n "${smoke_container:-}" ]]; then
      docker rm -f "$smoke_container" >/dev/null 2>&1 || true
    fi
  }
  trap cleanup_container EXIT

  docker run --detach \
    --name "$smoke_container" \
    --platform "$platform" \
    --publish 20128:20128 \
    "$image_ref"

  local attempt
  for (( attempt = 1; attempt <= max_attempts; attempt++ )); do
    if curl --fail --silent --show-error http://127.0.0.1:20128/api/health; then
      echo "${label} health check passed"
      return 0
    fi
    if (( attempt % 5 == 0 )); then
      echo "Waiting for ${label} health check (${attempt}/${max_attempts})" >&2
    fi
    sleep 2
  done

  echo "${label} health check failed; container logs follow:" >&2
  docker logs "$smoke_container" || true
  return 1
}

verify_platforms() {
  if [[ "$#" -ne 2 ]]; then
    echo "Usage: $0 verify-platforms <image-ref> <out-prefix>" >&2
    exit 2
  fi

  local image_ref="$1"
  local out_prefix="$2"

  docker buildx imagetools inspect "$image_ref" | tee "${out_prefix}.txt"
  docker buildx imagetools inspect --raw "$image_ref" > "${out_prefix}.json"

  local expected=$'linux/amd64\nlinux/arm64'
  local actual
  actual="$(jq -r '[.manifests[] | select(.platform != null and .platform.os != null and .platform.architecture != null) | "\(.platform.os)/\(.platform.architecture)"] | sort | .[]' "${out_prefix}.json")"
  if [[ "$actual" != "$expected" ]]; then
    echo "${image_ref} manifest platforms do not match exactly:" >&2
    printf '%s\n' "$actual" >&2
    return 1
  fi
}

cmd="${1:-}"
shift || true

case "$cmd" in
  smoke)
    smoke_image "$@"
    ;;
  verify-platforms)
    verify_platforms "$@"
    ;;
  *)
    echo "Unknown command: ${cmd:-<empty>}" >&2
    exit 2
    ;;
esac
