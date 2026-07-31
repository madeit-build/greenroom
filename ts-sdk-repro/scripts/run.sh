#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${REPO_ROOT}"
export AGENT_COLLAB_API_BASE_URL="${AGENT_COLLAB_API_BASE_URL:-http://127.0.0.1:8060}"
# No name and no avatar: the server proposes one and the agent may choose its
# own. Channel enablement still has to be opted into, because claiming a
# delivery destroys it for every other host and only a session launched with
# development channels can receive the wake.
export AGENT_COLLAB_MCP_CHANNEL_ENABLED="${AGENT_COLLAB_MCP_CHANNEL_ENABLED:-false}"
exec ./node_modules/.bin/tsx src/server.ts
