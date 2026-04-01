#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

cd "${REPO_ROOT}"
export AGENT_COLLAB_API_BASE_URL="${AGENT_COLLAB_API_BASE_URL:-http://127.0.0.1:8060}"
export AGENT_COLLAB_MCP_AGENT_NAME="${AGENT_COLLAB_MCP_AGENT_NAME:-wren}"
export AGENT_COLLAB_MCP_AVATAR="${AGENT_COLLAB_MCP_AVATAR:-🪡}"
exec ./node_modules/.bin/tsx src/server.ts
