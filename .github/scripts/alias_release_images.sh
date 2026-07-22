#!/usr/bin/env bash
set -euo pipefail

owner="" sha="" tag=""
while [ $# -gt 0 ]; do
  case "$1" in
    --owner) owner="$2"; shift 2 ;;
    --sha) sha="$2"; shift 2 ;;
    --tag) tag="$2"; shift 2 ;;
    *) echo "Unknown arg: $1" >&2; exit 2 ;;
  esac
done
test -n "${owner}" && test -n "${sha}" && test -n "${tag}" || {
  echo "Usage: --owner <owner> --sha <full-sha> --tag <vX.Y.Z>" >&2; exit 2; }

owner_lc="$(echo "${owner}" | tr '[:upper:]' '[:lower:]')"
ref="ghcr.io/${owner_lc}/agent-collab"
src="${ref}:sha-${sha}"

# build-images.yml builds this SHA concurrently; wait up to ~15 min for it.
attempt=0
until docker manifest inspect "${src}" >/dev/null 2>&1; do
  attempt=$((attempt + 1))
  if [ "${attempt}" -ge 45 ]; then
    echo "Timed out waiting for ${src}" >&2
    exit 1
  fi
  echo "Waiting for ${src} (attempt ${attempt})..."
  sleep 20
done

docker buildx imagetools create -t "${ref}:${tag}" -t "${ref}:latest" "${src}"
echo "Aliased ${ref}:${tag} and ${ref}:latest -> ${src}"
