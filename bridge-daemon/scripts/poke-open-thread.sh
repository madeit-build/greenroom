#!/usr/bin/env bash
set -euo pipefail

thread_url="${AGENT_COLLAB_BRIDGE_THREAD_URL:-}"

if [[ -z "${thread_url}" ]]; then
  echo "AGENT_COLLAB_BRIDGE_THREAD_URL is required" >&2
  exit 1
fi

if command -v open >/dev/null 2>&1; then
  open "${thread_url}"
  exit 0
fi

if command -v xdg-open >/dev/null 2>&1; then
  xdg-open "${thread_url}"
  exit 0
fi

echo "No supported browser opener found for ${thread_url}" >&2
exit 1
