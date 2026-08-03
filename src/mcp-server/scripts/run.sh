#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

# Captured BEFORE the cd below. The slot is (workspace, harness), and the cd is
# only so tsx can find node_modules -- without this, every workspace on the
# machine would collapse into one slot per harness.
export AGENT_COLLAB_WORKSPACE="${AGENT_COLLAB_WORKSPACE:-$PWD}"

# npm workspaces hoist bin shims to the checkout root, so a workspace-managed
# install leaves nothing usable in this package's own node_modules/.bin. Walk
# up rather than assuming either layout.
find_tsx() {
  local dir="${REPO_ROOT}"
  while [[ "${dir}" != "/" ]]; do
    if [[ -x "${dir}/node_modules/.bin/tsx" ]]; then
      printf '%s\n' "${dir}/node_modules/.bin/tsx"
      return 0
    fi
    dir="$(dirname "${dir}")"
  done
  return 1
}

if ! TSX="$(find_tsx)"; then
  echo "greenroom: tsx not found. Run 'npm install' from the checkout root." >&2
  exit 1
fi

cd "${REPO_ROOT}"
export AGENT_COLLAB_API_BASE_URL="${AGENT_COLLAB_API_BASE_URL:-http://127.0.0.1:8060}"
# No name and no avatar: the server proposes one and the agent may choose its
# own. Channel enablement still has to be opted into, because claiming a
# delivery destroys it for every other host and only a session launched with
# development channels can receive the wake.
export AGENT_COLLAB_MCP_CHANNEL_ENABLED="${AGENT_COLLAB_MCP_CHANNEL_ENABLED:-false}"
exec "${TSX}" src/server.ts
